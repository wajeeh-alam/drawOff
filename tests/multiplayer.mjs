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

function event(socket, name, predicate = () => true, timeout = 2_500) {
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
  socket.emit('join_room', { room, displayName: name });
  return {
    socket,
    assignment: await assignment,
    snapshot: await snapshot,
    state: await state,
    status: await status,
  };
}

function participant(snapshot, name) {
  const member = snapshot.participants.find(candidate => candidate.displayName === name);
  assert.ok(member, `missing participant ${name}`);
  return member;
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

  await noEvent(restoredJudge.socket, 'round_reset', 100);
  const reset = event(restoredJudge.socket, 'round_reset');
  assert.equal((await reset).phase, 'lobby');

  const nextRound = event(restoredJudge.socket, 'round_started');
  host.socket.emit('start_round', { room: gameRoom });
  await nextRound;
  // Losing an artist during drawing aborts the round safely back to the lobby.
  const cancelled = event(restoredJudge.socket, 'round_reset');
  const lobbyStatus = event(restoredJudge.socket, 'round_status', status => status.phase === 'lobby');
  artist.socket.disconnect();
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
  const reservedStarted = event(furtherJudge.socket, 'round_started');
  reservedHost.socket.emit('start_round', { room: reservedArtistRoom });
  await reservedStarted;

  const transferred = event(reserveJudge.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Reserve Judge').isHost);
  promoter.socket.emit('leave_room');
  const afterTransfer = await transferred;
  assert.equal(participant(afterTransfer, 'Reserve Judge').isHost, true);
  assert.equal(afterTransfer.hostId, participant(afterTransfer, 'Reserve Judge').id);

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
  const resultRoundStarted = event(resultJudge.socket, 'round_started');
  resultHost.socket.emit('start_round', { room: resultPromotionRoom });
  await resultRoundStarted;
  await event(resultJudge.socket, 'round_status', status => status.phase === 'voting');
  const resultEnded = event(resultHost.socket, 'round_ended');
  resultJudge.socket.emit('cast_vote', { room: resultPromotionRoom, vote: 'left' });
  await resultEnded;
  const resultReset = event(resultHost.socket, 'round_reset');
  const resultPromotion = event(resultHost.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Result Judge').role === 'right');
  resultArtist.socket.disconnect();
  assert.equal((await resultReset).phase, 'lobby');
  assert.equal(participant(await resultPromotion, 'Result Judge').role, 'right');

  console.log('PASS: matchmaking privacy, lobby roster/names, host-only meaningful starts, capacity/invalid rooms, bounded previews, results, reconnect, explicit leave, promotion, and host transfer');
} finally {
  clients.forEach(socket => socket.disconnect());
  if (server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
}
