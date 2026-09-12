import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';

// Keep the suite fast while still leaving a measurable results/reconnect window.
const port = 16000 + (process.pid % 1000);
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: {
    ...process.env,
    PORT: String(port),
    NODE_ENV: 'test',
    TURSO_DATABASE_URL: 'file::memory:',
    TURSO_AUTH_TOKEN: '',
    ROUND_DURATION_MS: '500',
    VOTING_DURATION_MS: '300',
    RESULT_DISPLAY_MS: '600',
    RECONNECT_MS: '1200',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let logs = '';
server.stdout.on('data', chunk => { logs += String(chunk); });
server.stderr.on('data', chunk => { logs += String(chunk); });
const clients = [];

function event(socket, name, predicate = () => true, timeout = 10_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, handler);
      reject(new Error(`Timeout waiting for ${name}\n${logs}`));
    }, timeout);
    function handler(data) {
      if (!predicate(data)) return;
      clearTimeout(timer);
      socket.off(name, handler);
      resolve(data);
    }
    socket.on(name, handler);
  });
}

async function noEvent(socket, name, actionOrMilliseconds = () => {}, milliseconds = 80) {
  let received;
  const handler = data => { received = data; };
  socket.on(name, handler);
  if (typeof actionOrMilliseconds === 'function') actionOrMilliseconds();
  else milliseconds = actionOrMilliseconds;
  await delay(milliseconds);
  socket.off(name, handler);
  assert.equal(received, undefined, `unexpected ${name}: ${JSON.stringify(received)}`);
}

async function connect(token) {
  const socket = io(`http://localhost:${port}`, {
    auth: { sessionId: token },
    autoConnect: false,
    reconnection: false,
  });
  clients.push(socket);
  const connected = event(socket, 'connect');
  socket.connect();
  await connected;
  return socket;
}

async function join({ token, name, room }) {
  const socket = await connect(token);
  const assignment = event(socket, 'room_assigned');
  const snapshot = event(socket, 'room_snapshot');
  const state = event(socket, 'room_state');
  const status = event(socket, 'round_status');
  const voteStatus = event(socket, 'vote_status');
  socket.emit('join_room', { room, displayName: name });
  return {
    socket,
    assignment: await assignment,
    snapshot: await snapshot.catch(error => { error.message = `join ${room} snapshot: ${error.message}`; throw error; }),
    state: await state,
    status: await status,
    voteStatus: await voteStatus,
  };
}

function participant(snapshot, name) {
  const member = snapshot.participants.find(candidate => candidate.displayName === name);
  assert.ok(member, `missing participant ${name}`);
  return member;
}

function scoreFor(scores, playerId) {
  return scores.find(entry => entry.playerId === playerId);
}

function namedEvent(socket, name, predicate, label) {
  return event(socket, name, predicate).catch(error => {
    error.message = `${label}: ${error.message}`;
    throw error;
  });
}

async function playRound({ room, host, judge, voteSocket, vote, extraVotes = [], resetSocket = host }) {
  const started = namedEvent(judge.socket, 'round_started', () => true, `${room} round started`);
  const voting = namedEvent(judge.socket, 'round_status', status => status.phase === 'voting', `${room} voting`);
  const reset = namedEvent(resetSocket.socket, 'round_reset', status => status.phase === 'lobby', `${room} reset`);
  host.socket.emit('start_round', { room });
  const round = await started;
  assert.ok(round.roundNumber > 0);
  await voting;
  const ended = namedEvent(judge.socket, 'round_ended', () => true, `${room} round ended`);
  voteSocket.socket.emit('cast_vote', { room, vote });
  for (const extra of extraVotes) extra.socket.emit('cast_vote', { room, vote: extra.vote });
  return { round, result: await ended, reset };
}

async function waitForReset(socket, label = 'round_reset') {
  try {
    return await event(socket, 'round_reset', reset => reset.phase === 'lobby');
  } catch (error) {
    error.message = `${label}: ${error.message}`;
    throw error;
  }
}

const stroke = {
  type: 'brush',
  colour: '#000000',
  width: 6,
  points: [{ x: 500, y: 375 }, { x: 510, y: 380 }],
};

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(logs || 'Server startup timed out')), 10_000);
    server.stdout.on('data', chunk => {
      if (String(chunk).includes('Server running')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Server exited ${code}: ${logs}`));
    });
  });

  // Invalid ids are rejected rather than creating an unintended room.
  const invalid = await connect('invalid-room-token');
  const invalidJoin = event(invalid, 'room_join_error');
  invalid.emit('join_room', { room: 'not a valid room!', displayName: 'Invalid' });
  assert.equal((await invalidJoin).code, 'invalid_room');

  // Capacity is advertised in every assignment and enforced atomically.
  const fullRoom = `full_${process.pid}`;
  const fullMembers = [await join({ token: 'full-0', name: 'Full 0', room: fullRoom })];
  const capacity = fullMembers[0].assignment.capacity;
  for (let index = 1; index < capacity; index += 1) {
    fullMembers.push(await join({ token: `full-${index}`, name: `Full ${index}`, room: fullRoom }));
  }
  const overflow = await connect('full-overflow');
  const fullError = event(overflow, 'room_join_error');
  overflow.emit('join_room', { room: fullRoom, displayName: 'Overflow' });
  assert.equal((await fullError).code, 'room_full');
  assert.equal(fullMembers.at(-1).snapshot.capacity, capacity);

  // Explicit-code lobbies are private: quick match may never place a stranger in one.
  const privateRoom = `private_${process.pid}`;
  await join({ token: 'private-host', name: 'Private Host', room: privateRoom });
  const matcher = await connect('matchmaker-token');
  const matchedAssignment = event(matcher, 'room_assigned');
  const matchedSnapshot = event(matcher, 'room_snapshot');
  matcher.emit('find_match', { displayName: 'Matchmaker' });
  const firstMatch = await matchedAssignment;
  const firstMatchSnapshot = await matchedSnapshot;
  assert.match(firstMatch.roomId, /^game_[A-HJ-NP-Z2-9]{6}$/);
  assert.notEqual(firstMatch.roomId, privateRoom);
  assert.equal(firstMatch.visibility, 'public');
  assert.equal(firstMatchSnapshot.visibility, 'public');

  // Matchmaking reuses an eligible public room, while explicit-code rooms
  // remain private and excluded from the pool.
  const matcherTwo = await connect('matchmaker-token-2');
  const secondMatchAssignment = event(matcherTwo, 'room_assigned');
  const secondMatchSnapshot = event(matcherTwo, 'room_snapshot');
  matcherTwo.emit('find_match', { displayName: 'Matchmaker 2' });
  const secondMatch = await secondMatchAssignment;
  const secondMatchRoom = await secondMatchSnapshot;
  assert.equal(secondMatch.roomId, firstMatch.roomId);
  assert.equal(secondMatch.visibility, 'public');
  assert.equal(secondMatchRoom.visibility, 'public');

  // A room stays in the lobby until its host explicitly starts a meaningful round.
  const gameRoom = `lifecycle_${process.pid}`;
  const host = await join({ token: 'host-token', name: 'Host', room: gameRoom });
  assert.equal(host.assignment.role, 'left');
  assert.equal(host.status.phase, 'lobby');
  assert.equal(participant(host.snapshot, 'Host').isHost, true);
  assert.equal(host.snapshot.memberCount, 1);
  assert.equal(host.snapshot.connectedCount, 1);

  const needArtists = event(host.socket, 'round_start_error');
  host.socket.emit('start_round', { room: gameRoom });
  assert.equal((await needArtists).code, 'need_artists');

  const artist = await join({ token: 'artist-token', name: 'Artist', room: gameRoom });
  assert.equal(artist.assignment.role, 'right');
  await noEvent(host.socket, 'round_started');

  const needJudge = event(host.socket, 'round_start_error');
  host.socket.emit('start_round', { room: gameRoom });
  assert.equal((await needJudge).code, 'need_judge');

  const judge = await join({ token: 'judge-token', name: 'Judge', room: gameRoom });
  assert.equal(judge.assignment.role, 'judge');
  assert.equal(participant(judge.snapshot, 'Host').isHost, true);
  assert.equal(participant(judge.snapshot, 'Artist').role, 'right');
  assert.equal(participant(judge.snapshot, 'Judge').role, 'judge');

  // Preview traffic is ignored before a round, even from a valid artist.
  await noEvent(host.socket, 'opponent_draw_preview', () => {
    artist.socket.emit('draw_preview', { room: gameRoom, side: 'right', stroke, drawStroke: stroke });
  });

  const nonHostStart = event(artist.socket, 'round_start_error');
  artist.socket.emit('start_round', { room: gameRoom });
  assert.equal((await nonHostStart).code, 'not_host');

  const started = event(judge.socket, 'round_started');
  host.socket.emit('start_round', { room: gameRoom });
  const round = await started;
  assert.ok(round.prompt);
  assert.ok(round.endsAt > Date.now());

  // A judge cannot preview, and an artist cannot preview the other canvas.
  await noEvent(artist.socket, 'opponent_draw_preview', () => {
    judge.socket.emit('draw_preview', { room: gameRoom, side: 'left', stroke, drawStroke: stroke });
  });
  await noEvent(artist.socket, 'opponent_draw_preview', () => {
    host.socket.emit('draw_preview', { room: gameRoom, side: 'right', stroke, drawStroke: stroke });
  });

  const preview = event(artist.socket, 'opponent_draw_preview');
  const previewForJudge = event(judge.socket, 'opponent_draw_preview');
  host.socket.emit('draw_preview', { room: gameRoom, side: 'left', stroke, drawStroke: stroke });
  assert.deepEqual(await preview, { side: 'left', stroke, strokeId: null });
  assert.deepEqual(await previewForJudge, { side: 'left', stroke, strokeId: null });

  // Preview segments are capped before copying; long strokes stream as bounded deltas.
  const oversizedPreview = { ...stroke, points: Array.from({ length: 129 }, () => ({ x: 500, y: 375 })) };
  await noEvent(judge.socket, 'opponent_draw_preview', () => {
    host.socket.emit('draw_preview', { room: gameRoom, side: 'left', strokeId: 'too-long', segment: oversizedPreview });
  });
  const leftPreview = event(judge.socket, 'opponent_draw_preview', data => data.strokeId === 'left-live');
  const rightPreview = event(judge.socket, 'opponent_draw_preview', data => data.strokeId === 'right-live');
  host.socket.emit('draw_preview', { room: gameRoom, side: 'left', strokeId: 'left-live', segment: stroke });
  artist.socket.emit('draw_preview', { room: gameRoom, side: 'right', strokeId: 'right-live', segment: stroke });
  assert.deepEqual(await leftPreview, { side: 'left', stroke, strokeId: 'left-live' });
  assert.deepEqual(await rightPreview, { side: 'right', stroke, strokeId: 'right-live' });

  // Committed strokes remain role-gated and are shared as durable room state.
  const drawn = event(judge.socket, 'room_state', state => state.left.history.length === 1);
  host.socket.emit('draw', { room: gameRoom, side: 'left', drawStroke: stroke });
  assert.deepEqual((await drawn).left.history, [stroke]);

  // A judge may refresh mid-drawing without changing role, durable history, prompt, or deadline.
  judge.socket.disconnect();
  const drawingJudge = await join({ token: 'judge-token', name: 'Judge', room: gameRoom });
  assert.equal(drawingJudge.assignment.role, 'judge');
  assert.equal(drawingJudge.status.phase, 'drawing');
  assert.equal(drawingJudge.status.prompt, round.prompt);
  assert.equal(drawingJudge.status.endsAt, round.endsAt);
  assert.deepEqual(drawingJudge.state.left.history, [stroke]);

  const voting = event(drawingJudge.socket, 'round_status', status => status.phase === 'voting');
  const votingStatus = await voting;
  assert.equal(votingStatus.prompt, round.prompt);
  const voteStatus = event(host.socket, 'vote_status', status => status.votesCast === 1);
  drawingJudge.socket.emit('cast_vote', { room: gameRoom, vote: 'left' });
  assert.equal((await voteStatus).eligibleVoters, 1);

  // A voting reconnect receives the same deadline and its prior vote.
  drawingJudge.socket.disconnect();
  const votingJudge = await join({ token: 'judge-token', name: 'Judge', room: gameRoom });
  assert.equal(votingJudge.assignment.role, 'judge');
  assert.equal(votingJudge.status.phase, 'voting');
  assert.equal(votingJudge.status.prompt, round.prompt);
  assert.equal(votingJudge.status.endsAt, votingStatus.endsAt);
  assert.equal(votingJudge.status.vote, 'left');

  const ended = event(votingJudge.socket, 'round_ended');
  const result = await ended;
  assert.equal(result.winner, 'left');
  assert.equal(result.leftVotes, 1);
  assert.equal(result.rightVotes, 0);
  assert.ok(result.displayUntil - Date.now() > 180, 'results should persist for a visible interval');

  // Refresh reconnect keeps a non-departing member's seat, vote, name, and result snapshot.
  const memberCountBeforeRefresh = votingJudge.assignment.memberCount;
  votingJudge.socket.disconnect();
  const restoredJudge = await join({ token: 'judge-token', name: 'Judge renamed by client', room: gameRoom });
  assert.equal(restoredJudge.assignment.role, 'judge');
  assert.equal(restoredJudge.status.phase, 'results');
  assert.deepEqual(restoredJudge.status.result, result);
  assert.equal(restoredJudge.assignment.memberCount, memberCountBeforeRefresh);
  assert.equal(restoredJudge.snapshot.participants.filter(member => member.id === restoredJudge.socket.id).length, 1);
  assert.equal(participant(restoredJudge.snapshot, 'Judge renamed by client').role, 'judge');

  const reset = namedEvent(restoredJudge.socket, 'round_reset', data => data.phase === 'lobby', 'lifecycle lobby reset');
  const resetSnapshot = namedEvent(restoredJudge.socket, 'room_snapshot', snapshot => snapshot.roomId === gameRoom, 'lifecycle post-reset snapshot');
  await noEvent(restoredJudge.socket, 'round_reset', 100);
  assert.equal((await reset).phase, 'lobby');
  const lifecycleRoster = await resetSnapshot;
  const lifecycleSockets = [host, artist, restoredJudge, votingJudge, drawingJudge];
  const lifecycleArtists = lifecycleRoster.participants.filter(member =>
    member.connected && (member.role === 'left' || member.role === 'right'));
  assert.equal(lifecycleArtists.length, 2);
  for (const role of ['left', 'right']) {
    assert.equal(lifecycleArtists.filter(member => member.role === role).length, 1);
  }

  const nextRound = namedEvent(restoredJudge.socket, 'round_started', () => true, 'lifecycle next round');
  host.socket.emit('start_round', { room: gameRoom });
  const nextRoundData = await nextRound;
  assert.notEqual(nextRoundData.prompt, round.prompt, 'consecutive prompts should vary');
  // Losing an artist during drawing aborts the round safely back to the lobby.
  const cancelled = namedEvent(restoredJudge.socket, 'round_reset', reset => reset.reason === 'artist_disconnected', 'lifecycle cancellation reset');
  const lobbyStatus = namedEvent(restoredJudge.socket, 'round_status', status => status.phase === 'lobby', 'lifecycle cancellation status');
  const leftArtist = lifecycleArtists.find(member =>
    member.role === 'left' && member.playerId !== restoredJudge.assignment.playerId)
    ?? lifecycleArtists.find(member => member.playerId !== restoredJudge.assignment.playerId);
  const leftArtistSocket = lifecycleSockets.find(candidate => candidate.assignment.playerId === leftArtist.playerId);
  assert.ok(leftArtistSocket, 'left artist socket should be discoverable by playerId');
  leftArtistSocket.socket.disconnect();
  assert.equal((await cancelled).reason, 'artist_disconnected');
  assert.equal((await lobbyStatus).phase, 'lobby');

  // Explicit leave removes a seat immediately, promotes/rebalances, and transfers host control.
  const promotionRoom = `promotion_${process.pid}`;
  const promoter = await join({ token: 'promoter-host', name: 'Promoter Host', room: promotionRoom });
  const departingArtist = await join({ token: 'promoter-artist', name: 'Departing Artist', room: promotionRoom });
  const reserveJudge = await join({ token: 'promoter-judge', name: 'Reserve Judge', room: promotionRoom });
  const promoted = event(promoter.socket, 'room_snapshot', snapshot =>
    snapshot.memberCount === 2 && participant(snapshot, 'Reserve Judge').role === 'right');
  departingArtist.socket.emit('leave_room');
  const afterPromotion = await promoted;
  assert.equal(participant(afterPromotion, 'Promoter Host').isHost, true);
  assert.equal(participant(afterPromotion, 'Reserve Judge').role, 'right');

  // An artist disconnecting in the lobby keeps a reconnect reservation, but
  // releases the connected seat so a later judge is promoted into it.
  const reservedArtistRoom = `reserved_artist_${process.pid}`;
  const reservedHost = await join({ token: 'reserved-host', name: 'Reserved Host', room: reservedArtistRoom });
  const reservedArtist = await join({ token: 'reserved-artist', name: 'Former Artist', room: reservedArtistRoom });
  const existingJudge = await join({ token: 'reserved-judge', name: 'Existing Judge', room: reservedArtistRoom });
  const promotedAssignment = event(existingJudge.socket, 'player_side_assigned', side => side === 'right');
  const artistReleased = event(reservedHost.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Former Artist').role === 'judge');
  reservedArtist.socket.disconnect();
  const releasedSnapshot = await artistReleased;
  assert.equal(participant(releasedSnapshot, 'Former Artist').role, 'judge');
  assert.equal(await promotedAssignment, 'right');

  const replacementJudge = await join({ token: 'replacement-judge', name: 'Replacement Judge', room: reservedArtistRoom });
  assert.equal(replacementJudge.assignment.role, 'judge');
  const furtherJudge = await join({ token: 'further-judge', name: 'Further Judge', room: reservedArtistRoom });
  assert.equal(furtherJudge.assignment.role, 'judge');

  // Reconnecting the former artist restores its reservation as a judge and
  // does not duplicate either artist role.
  const restoredArtist = await join({ token: 'reserved-artist', name: 'Former Artist Restored', room: reservedArtistRoom });
  assert.equal(restoredArtist.assignment.role, 'judge');
  const restoredParticipants = restoredArtist.snapshot.participants;
  assert.equal(restoredParticipants.filter(member => member.role === 'left').length, 1);
  assert.equal(restoredParticipants.filter(member => member.role === 'right').length, 1);
  assert.equal(restoredParticipants.filter(member => member.role === 'judge').length, 3);

  // The offline reservation does not block a meaningful start once both
  // connected artists and a further connected judge are present.
  const reservedStarted = namedEvent(furtherJudge.socket, 'round_started', () => true, 'reserved round started');
  reservedHost.socket.emit('start_round', { room: reservedArtistRoom });
  await reservedStarted;

  const transferred = event(reserveJudge.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Reserve Judge').isHost);
  promoter.socket.emit('leave_room');
  const afterTransfer = await transferred;
  assert.equal(participant(afterTransfer, 'Reserve Judge').isHost, true);
  assert.equal(afterTransfer.hostId, participant(afterTransfer, 'Reserve Judge').id);

  // A transferred host can successfully start once the promoted artist and
  // judge seats are present.
  const transferredStartRoom = `transferred_start_${process.pid}`;
  const transferStartA = await join({ token: 'transfer-start-a', name: 'Transfer A', room: transferredStartRoom });
  const transferStartB = await join({ token: 'transfer-start-b', name: 'Transfer B', room: transferredStartRoom });
  const transferStartC = await join({ token: 'transfer-start-c', name: 'Transfer C', room: transferredStartRoom });
  const transferStartD = await join({ token: 'transfer-start-d', name: 'Transfer D', room: transferredStartRoom });
  const transferredPromotion = namedEvent(transferStartC.socket, 'player_side_assigned', side => side === 'left', 'transferred host promotion');
  transferStartA.socket.emit('leave_room');
  assert.equal(await transferredPromotion, 'left');
  const transferredRound = namedEvent(transferStartC.socket, 'round_started', () => true, 'transferred host start');
  transferStartB.socket.emit('start_round', { room: transferredStartRoom });
  await transferredRound;

  // When the final member explicitly leaves, a later room-code join starts cleanly.
  reserveJudge.socket.emit('leave_room');
  const recreated = await join({ token: 'recreated-member', name: 'Recreated', room: promotionRoom });
  assert.equal(recreated.assignment.role, 'left');
  assert.equal(recreated.snapshot.memberCount, 1);

  // An artist leaving during the result reveal releases the seat at reset and promotes a judge.
  const resultPromotionRoom = `result_promotion_${process.pid}`;
  const resultHost = await join({ token: 'result-host', name: 'Result Host', room: resultPromotionRoom });
  const resultArtist = await join({ token: 'result-artist', name: 'Result Artist', room: resultPromotionRoom });
  const resultJudge = await join({ token: 'result-judge', name: 'Result Judge', room: resultPromotionRoom });
  const resultRoundStarted = namedEvent(resultJudge.socket, 'round_started', () => true, 'result promotion round started');
  const resultVoting = namedEvent(resultJudge.socket, 'round_status', status => status.phase === 'voting', 'result promotion voting');
  resultHost.socket.emit('start_round', { room: resultPromotionRoom });
  await resultRoundStarted;
  await resultVoting;
  const resultEnded = namedEvent(resultHost.socket, 'round_ended', () => true, 'result promotion round ended');
  resultJudge.socket.emit('cast_vote', { room: resultPromotionRoom, vote: 'left' });
  await resultEnded;
  const resultReset = namedEvent(resultHost.socket, 'round_reset', data => data.phase === 'lobby', 'result promotion reset');
  const resultPromotion = namedEvent(resultHost.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Result Judge').role === 'left', 'result promotion');
  resultArtist.socket.disconnect();
  assert.equal((await resultReset).phase, 'lobby');
  assert.equal(participant(await resultPromotion, 'Result Judge').role, 'left');

  // Completed rounds award exactly one point to the winning artist, ties award
  // zero, and cancellation awards zero without advancing the round number.
  const scoreRoom = `score_contract_${process.pid}`;
  const scoreHost = await join({ token: 'score-a', name: 'Score A', room: scoreRoom });
  const scoreArtist = await join({ token: 'score-b', name: 'Score B', room: scoreRoom });
  const scoreJudge = await join({ token: 'score-c', name: 'Score C', room: scoreRoom });
  const scoreJudgeTwo = await join({ token: 'score-d', name: 'Score D', room: scoreRoom });
  const scoreAId = scoreHost.assignment.playerId;
  const scoreBId = scoreArtist.assignment.playerId;
  const scoreCId = scoreJudge.assignment.playerId;
  const firstScoreRound = await playRound({ room: scoreRoom, host: scoreHost, judge: scoreJudge, voteSocket: scoreJudge, vote: 'left', extraVotes: [{ socket: scoreJudgeTwo.socket, vote: 'left' }] });
  assert.equal(firstScoreRound.result.winner, 'left');
  assert.equal(scoreFor(firstScoreRound.result.scores, scoreAId).score, 1);
  assert.equal(scoreFor(firstScoreRound.result.scores, scoreBId).score, 0);
  await firstScoreRound.reset;

  const tieRound = await playRound({ room: scoreRoom, host: scoreHost, judge: scoreHost, voteSocket: scoreHost, vote: 'left', extraVotes: [{ socket: scoreArtist.socket, vote: 'right' }] });
  assert.equal(tieRound.result.winner, 'tie');
  assert.equal(scoreFor(tieRound.result.scores, scoreAId).score, 1);
  assert.equal(scoreFor(tieRound.result.scores, scoreBId).score, 0);
  await tieRound.reset;

  // A cancellation is not a completed round and leaves scores untouched.
  const cancelRoom = `score_cancel_${process.pid}`;
  const cancelHost = await join({ token: 'cancel-a', name: 'Cancel A', room: cancelRoom });
  const cancelArtist = await join({ token: 'cancel-b', name: 'Cancel B', room: cancelRoom });
  const cancelJudge = await join({ token: 'cancel-c', name: 'Cancel C', room: cancelRoom });
  const cancelJudgeTwo = await join({ token: 'cancel-d', name: 'Cancel D', room: cancelRoom });
  const cancelAId = cancelHost.assignment.playerId;
  const cancelledRoundNumber = 1;
  const cancellationStarted = namedEvent(cancelJudge.socket, 'round_started', () => true, 'score cancellation round started');
  cancelHost.socket.emit('start_round', { room: cancelRoom });
  const cancellationRound = await cancellationStarted;
  assert.equal(cancellationRound.roundNumber, cancelledRoundNumber);
  const scoreCancelled = namedEvent(cancelJudge.socket, 'round_cancelled', () => true, 'score cancellation event');
  const scoreCancelledReset = namedEvent(cancelJudge.socket, 'round_reset', reset => reset.reason === 'artist_disconnected', 'score cancellation reset');
  const scoreCancelledVotes = namedEvent(cancelJudge.socket, 'vote_status', status =>
    status.votesCast === 0 && status.connectedVotes === 0 && status.eligibleVoters === 1, 'score cancellation vote clear');
  cancelHost.socket.disconnect();
  assert.equal((await scoreCancelled).reason, 'artist_disconnected');
  assert.equal((await scoreCancelledReset).reason, 'artist_disconnected');
  assert.deepEqual(await scoreCancelledVotes, { votesCast: 0, connectedVotes: 0, eligibleVoters: 1 });
  const scoreAfterCancel = await join({ token: 'cancel-a', name: 'Cancel A Returned', room: cancelRoom });
  assert.equal(scoreAfterCancel.assignment.playerId, cancelAId);
  assert.equal(scoreAfterCancel.snapshot.roundNumber, cancelledRoundNumber);
  assert.equal(scoreFor(scoreAfterCancel.snapshot.scores, cancelAId).score, 0);
  const cancelBId = cancelArtist.assignment.playerId;
  const cancelCId = cancelJudge.assignment.playerId;
  const cancelDId = cancelJudgeTwo.assignment.playerId;
  const expectedCancelledPairing = [`left:${cancelCId}`, `right:${cancelBId}`].sort();
  assert.deepEqual(scoreAfterCancel.snapshot.participants
    .filter(member => member.role === 'left' || member.role === 'right')
    .map(member => `${member.role}:${member.playerId}`).sort(), expectedCancelledPairing);
  const followupResult = await playRound({ room: cancelRoom, host: cancelArtist, judge: scoreAfterCancel, voteSocket: scoreAfterCancel, vote: 'left' });
  assert.equal(followupResult.round.roundNumber, cancelledRoundNumber + 1);
  assert.notEqual(followupResult.round.prompt, cancellationRound.prompt, 'canceled prompt must not repeat');
  // Queue math: initial [A,B,C,D], cancellation does not rotate; follow-up
  // artists are [C,B], so completed reset yields [A,D,C,B] => A/D artists.
  const expectedFollowupPairing = [`left:${cancelAId}`, `right:${cancelDId}`].sort();
  const followupAfterReset = namedEvent(cancelArtist.socket, 'room_snapshot', snapshot =>
    snapshot.participants.some(member => member.playerId === cancelAId && member.role === 'left')
      && snapshot.participants.some(member => member.playerId === cancelDId && member.role === 'right'), 'cancellation follow-up post-reset rotation');
  await followupResult.reset;
  const followupSnapshot = await followupAfterReset;
  assert.deepEqual(followupSnapshot.participants
    .filter(member => member.role === 'left' || member.role === 'right')
    .map(member => `${member.role}:${member.playerId}`).sort(), expectedFollowupPairing);

  // Three-player rotation is queue order, and scores follow playerId across
  // side changes: A/B -> C/A -> B/C.
  const threeRoom = `rotation_three_${process.pid}`;
  const threeA = await join({ token: 'three-a', name: 'Three A', room: threeRoom });
  const threeB = await join({ token: 'three-b', name: 'Three B', room: threeRoom });
  const threeC = await join({ token: 'three-c', name: 'Three C', room: threeRoom });
  const threeIds = [threeA.assignment.playerId, threeB.assignment.playerId, threeC.assignment.playerId];
  let threeRound = await playRound({ room: threeRoom, host: threeA, judge: threeC, voteSocket: threeC, vote: 'left' });
  assert.equal(threeRound.result.winner, 'left');
  const threeAfterOnePromise = namedEvent(threeA.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Three C').role === 'left' && participant(snapshot, 'Three A').role === 'right'
      && scoreFor(snapshot.scores, threeA.assignment.playerId).score === 1, 'three after one');
  await threeRound.reset;
  const threeAfterOne = await threeAfterOnePromise;
  assert.equal(participant(threeAfterOne, 'Three C').role, 'left');
  assert.equal(participant(threeAfterOne, 'Three A').role, 'right');
  threeRound = await playRound({ room: threeRoom, host: threeA, judge: threeB, voteSocket: threeB, vote: 'left' });
  const threeAfterTwoPromise = namedEvent(threeA.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Three B').role === 'left' && participant(snapshot, 'Three C').role === 'right', 'three after two');
  await threeRound.reset;
  const threeAfterTwo = await threeAfterTwoPromise;
  assert.equal(participant(threeAfterTwo, 'Three B').role, 'left');
  assert.equal(participant(threeAfterTwo, 'Three C').role, 'right');
  assert.equal(scoreFor(threeRound.result.scores, threeIds[2]).score, 1);

  // Four-player rotation alternates A/B -> C/D -> A/B.
  const fourRoom = `rotation_four_${process.pid}`;
  const fourA = await join({ token: 'four-a', name: 'Four A', room: fourRoom });
  const fourB = await join({ token: 'four-b', name: 'Four B', room: fourRoom });
  const fourC = await join({ token: 'four-c', name: 'Four C', room: fourRoom });
  const fourD = await join({ token: 'four-d', name: 'Four D', room: fourRoom });
  const fourRoundOne = await playRound({ room: fourRoom, host: fourA, judge: fourC, voteSocket: fourC, vote: 'left' });
  const fourAfterOnePromise = namedEvent(fourA.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Four C').role === 'left' && participant(snapshot, 'Four D').role === 'right'
      && scoreFor(snapshot.scores, fourA.assignment.playerId).score === 1, 'four after one');
  await fourRoundOne.reset;
  const fourAfterOne = await fourAfterOnePromise;
  assert.equal(participant(fourAfterOne, 'Four C').role, 'left');
  assert.equal(participant(fourAfterOne, 'Four D').role, 'right');
  const fourRoundTwo = await playRound({ room: fourRoom, host: fourA, judge: fourA, voteSocket: fourA, vote: 'right' });
  const fourAfterTwoPromise = namedEvent(fourA.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Four A').role === 'left' && participant(snapshot, 'Four B').role === 'right', 'four after two');
  await fourRoundTwo.reset;
  const fourAfterTwo = await fourAfterTwoPromise;
  assert.equal(participant(fourAfterTwo, 'Four A').role, 'left');
  assert.equal(participant(fourAfterTwo, 'Four B').role, 'right');

  // A result is immutable through reconnect and the reveal interval; no
  // rotation or role assignment occurs until displayUntil.
  const immutableRoom = `immutable_result_${process.pid}`;
  const immutableA = await join({ token: 'immutable-a', name: 'Immutable A', room: immutableRoom });
  const immutableB = await join({ token: 'immutable-b', name: 'Immutable B', room: immutableRoom });
  const immutableJudge = await join({ token: 'immutable-c', name: 'Immutable Judge', room: immutableRoom });
  const immutableResultPromise = playRound({ room: immutableRoom, host: immutableA, judge: immutableJudge, voteSocket: immutableJudge, vote: 'left', resetSocket: immutableJudge });
  const immutableRound = await immutableResultPromise;
  const immutableResult = immutableRound.result;
  const immutableArtistId = immutableA.assignment.playerId;
  assert.equal(immutableResult.leftArtist.playerId, immutableArtistId);
  assert.equal(immutableResult.leftArtist.displayName, 'Immutable A');
  assert.equal(scoreFor(immutableResult.scores, immutableArtistId).score, 1);
  immutableA.socket.disconnect();
  const immutableReconnected = await join({ token: 'immutable-a', name: 'Immutable A Refreshed', room: immutableRoom });
  assert.equal(immutableReconnected.assignment.playerId, immutableArtistId);
  assert.equal(immutableReconnected.assignment.role, 'left');
  assert.deepEqual(immutableReconnected.status.result, immutableResult);
  let unexpectedJudgeAssignment = false;
  const judgeAssignmentHandler = () => { unexpectedJudgeAssignment = true; };
  immutableReconnected.socket.on('judge_assigned', judgeAssignmentHandler);
  const immutablePostReset = namedEvent(immutableReconnected.socket, 'room_snapshot', snapshot =>
    snapshot.participants.some(member => member.playerId === immutableJudge.assignment.playerId && member.role === 'left')
      && snapshot.participants.some(member => member.playerId === immutableArtistId && member.role === 'right'), 'immutable post-reset rotation');
  await immutableRound.reset;
  immutableReconnected.socket.off('judge_assigned', judgeAssignmentHandler);
  assert.equal(unexpectedJudgeAssignment, false, 'artist must not be reassigned as judge during results reveal');
  const immutableResetSnapshot = await immutablePostReset;
  assert.equal(immutableResetSnapshot.participants.find(member => member.playerId === immutableJudge.assignment.playerId).role, 'left');
  assert.equal(immutableResetSnapshot.participants.find(member => member.playerId === immutableArtistId).role, 'right');

  // Queue order fills a vacancy, offline reservations are skipped, and a
  // late joiner waits as a judge when no vacancy exists.
  const vacancyRoom = `vacancy_queue_${process.pid}`;
  const vacancyA = await join({ token: 'vacancy-a', name: 'Vacancy A', room: vacancyRoom });
  const vacancyB = await join({ token: 'vacancy-b', name: 'Vacancy B', room: vacancyRoom });
  const vacancyOffline = await join({ token: 'vacancy-c', name: 'Offline C', room: vacancyRoom });
  const vacancyD = await join({ token: 'vacancy-d', name: 'Vacancy D', room: vacancyRoom });
  vacancyOffline.socket.disconnect();
  const vacancyPromotion = event(vacancyD.socket, 'player_side_assigned', side => side === 'left');
  vacancyA.socket.emit('leave_room');
  assert.equal(await vacancyPromotion, 'left');
  const late = await join({ token: 'vacancy-e', name: 'Late E', room: vacancyRoom });
  assert.equal(late.assignment.role, 'judge');
  assert.equal(late.snapshot.memberCount, 4);

  // Host-only start can be reused after reset; non-host and in-progress
  // starts are rejected, while a transferred host can start.
  const inProgress = event(fourA.socket, 'round_started');
  fourA.socket.emit('start_round', { room: fourRoom });
  await inProgress;
  const notHost = event(fourB.socket, 'round_start_error');
  fourB.socket.emit('start_round', { room: fourRoom });
  assert.equal((await notHost).code, 'not_host');
  const transferredStart = event(fourA.socket, 'round_start_error');
  fourA.socket.emit('start_round', { room: fourRoom });
  assert.equal((await transferredStart).code, 'not_in_lobby');

  // Voting progress is counted by both retained votes and currently
  // connected voted judges; revotes replace without double-counting.
  const voteRoom = `vote_progress_${process.pid}`;
  const voteA = await join({ token: 'vote-a', name: 'Vote A', room: voteRoom });
  const voteB = await join({ token: 'vote-b', name: 'Vote B', room: voteRoom });
  const voteC = await join({ token: 'vote-c', name: 'Vote C', room: voteRoom });
  const voteD = await join({ token: 'vote-d', name: 'Vote D', room: voteRoom });
  assert.deepEqual(voteD.voteStatus, { votesCast: 0, connectedVotes: 0, eligibleVoters: 2 });
  const voteStarted = namedEvent(voteC.socket, 'round_started', () => true, 'vote contract started');
  const voteVoting = namedEvent(voteC.socket, 'round_status', status => status.phase === 'voting', 'vote contract voting');
  voteA.socket.emit('start_round', { room: voteRoom });
  await voteStarted;
  await voteVoting;

  const firstVote = namedEvent(voteD.socket, 'vote_status', status =>
    status.votesCast === 1 && status.connectedVotes === 1 && status.eligibleVoters === 2, 'first vote status');
  voteC.socket.emit('cast_vote', { room: voteRoom, vote: 'left' });
  assert.deepEqual(await firstVote, { votesCast: 1, connectedVotes: 1, eligibleVoters: 2 });
  const revote = namedEvent(voteD.socket, 'vote_status', status =>
    status.votesCast === 1 && status.connectedVotes === 1 && status.eligibleVoters === 2, 'revote status');
  voteC.socket.emit('cast_vote', { room: voteRoom, vote: 'right' });
  assert.deepEqual(await revote, { votesCast: 1, connectedVotes: 1, eligibleVoters: 2 });
  const secondVote = namedEvent(voteC.socket, 'vote_status', status =>
    status.votesCast === 2 && status.connectedVotes === 2 && status.eligibleVoters === 2, 'second vote status');
  voteD.socket.emit('cast_vote', { room: voteRoom, vote: 'left' });
  assert.deepEqual(await secondVote, { votesCast: 2, connectedVotes: 2, eligibleVoters: 2 });

  const votedDisconnect = namedEvent(voteD.socket, 'vote_status', status =>
    status.votesCast === 2 && status.connectedVotes === 1 && status.eligibleVoters === 1, 'voted judge disconnect status');
  voteC.socket.disconnect();
  assert.deepEqual(await votedDisconnect, { votesCast: 2, connectedVotes: 1, eligibleVoters: 1 });
  const restoredStatus = namedEvent(voteD.socket, 'vote_status', status =>
    status.votesCast === 2 && status.connectedVotes === 2 && status.eligibleVoters === 2, 'voted judge reconnect status');
  const restoredVote = await join({ token: 'vote-c', name: 'Vote C Restored', room: voteRoom });
  assert.equal(restoredVote.assignment.playerId, voteC.assignment.playerId);
  assert.equal(restoredVote.status.vote, 'right');
  assert.deepEqual(restoredVote.voteStatus, { votesCast: 2, connectedVotes: 2, eligibleVoters: 2 });
  // The peer listener is installed before reconnect; restoration must not
  // require a revote or any extra action.
  await restoredStatus;

  const leaveVote = namedEvent(voteD.socket, 'vote_status', () => true, 'explicit vote leave');
  restoredVote.socket.emit('leave_room');
  assert.deepEqual(await leaveVote, { votesCast: 1, connectedVotes: 1, eligibleVoters: 1 });
  const finalVoteResult = namedEvent(voteA.socket, 'round_ended', result =>
    result.leftVotes === 1 && result.rightVotes === 0, 'vote contract final tally');
  await finalVoteResult;

  // An unvoted judge affects only eligibility while disconnected and is
  // restored without inventing a vote.
  const unvotedRoom = `vote_unvoted_${process.pid}`;
  const unvotedA = await join({ token: 'unvoted-a', name: 'Unvoted A', room: unvotedRoom });
  const unvotedB = await join({ token: 'unvoted-b', name: 'Unvoted B', room: unvotedRoom });
  const unvotedC = await join({ token: 'unvoted-c', name: 'Unvoted C', room: unvotedRoom });
  const unvotedD = await join({ token: 'unvoted-d', name: 'Unvoted D', room: unvotedRoom });
  const unvotedStarted = namedEvent(unvotedC.socket, 'round_started', () => true, 'unvoted round started');
  const unvotedVoting = namedEvent(unvotedC.socket, 'round_status', status => status.phase === 'voting', 'unvoted voting');
  unvotedA.socket.emit('start_round', { room: unvotedRoom });
  await unvotedStarted;
  await unvotedVoting;
  const unvotedDisconnect = namedEvent(unvotedC.socket, 'vote_status', status =>
    status.votesCast === 0 && status.connectedVotes === 0 && status.eligibleVoters === 1, 'unvoted disconnect status');
  unvotedD.socket.disconnect();
  assert.deepEqual(await unvotedDisconnect, { votesCast: 0, connectedVotes: 0, eligibleVoters: 1 });
  const unvotedRestored = await join({ token: 'unvoted-d', name: 'Unvoted D Restored', room: unvotedRoom });
  assert.equal(unvotedRestored.status.vote, null);
  assert.deepEqual(unvotedRestored.voteStatus, { votesCast: 0, connectedVotes: 0, eligibleVoters: 2 });

  // A judge joining during voting increments eligibility, and its first vote
  // increments both vote counters exactly once.
  const midJoinRoom = `vote_midjoin_${process.pid}`;
  const midA = await join({ token: 'mid-a', name: 'Mid A', room: midJoinRoom });
  const midB = await join({ token: 'mid-b', name: 'Mid B', room: midJoinRoom });
  const midC = await join({ token: 'mid-c', name: 'Mid C', room: midJoinRoom });
  const midStarted = namedEvent(midC.socket, 'round_started', () => true, 'mid-join started');
  const midVoting = namedEvent(midC.socket, 'round_status', status => status.phase === 'voting', 'mid-join voting');
  midA.socket.emit('start_round', { room: midJoinRoom });
  await midStarted;
  await midVoting;
  const midJoinStatus = namedEvent(midC.socket, 'vote_status', status =>
    status.votesCast === 0 && status.connectedVotes === 0 && status.eligibleVoters === 2, 'mid-join eligibility');
  const midD = await join({ token: 'mid-d', name: 'Mid D', room: midJoinRoom });
  assert.equal(midD.assignment.role, 'judge');
  assert.deepEqual(await midJoinStatus, { votesCast: 0, connectedVotes: 0, eligibleVoters: 2 });
  const midVote = namedEvent(midC.socket, 'vote_status', status =>
    status.votesCast === 1 && status.connectedVotes === 1 && status.eligibleVoters === 2, 'mid-join vote status');
  midD.socket.emit('cast_vote', { room: midJoinRoom, vote: 'right' });
  assert.deepEqual(await midVote, { votesCast: 1, connectedVotes: 1, eligibleVoters: 2 });

  console.log('PASS: matchmaking privacy, lobby roster/names, host-only meaningful starts, capacity/invalid rooms, bounded previews, results, reconnect, explicit leave, promotion, and host transfer');
} finally {
  clients.forEach(socket => socket.disconnect());
  if (server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
}
