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
    VOTING_DURATION_MS: '140',
    RESULT_DISPLAY_MS: '600',
    RECONNECT_MS: '300',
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

async function noEvent(socket, name, milliseconds = 80) {
  let received;
  const handler = data => { received = data; };
  socket.on(name, handler);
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
  const status = event(socket, 'round_status');
  socket.emit('join_room', { room, displayName: name });
  return {
    socket,
    assignment: await assignment,
    snapshot: await snapshot,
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
  artist.socket.emit('draw_preview', { room: gameRoom, side: 'right', stroke, drawStroke: stroke });
  await noEvent(host.socket, 'opponent_draw_preview');

  const nonHostStart = event(artist.socket, 'round_start_error');
  artist.socket.emit('start_round', { room: gameRoom });
  assert.equal((await nonHostStart).code, 'not_host');

  const started = event(judge.socket, 'round_started');
  host.socket.emit('start_round', { room: gameRoom });
  const round = await started;
  assert.ok(round.prompt);
  assert.ok(round.endsAt > Date.now());

  // A judge cannot preview, and an artist cannot preview the other canvas.
  judge.socket.emit('draw_preview', { room: gameRoom, side: 'left', stroke, drawStroke: stroke });
  await noEvent(artist.socket, 'opponent_draw_preview');
  host.socket.emit('draw_preview', { room: gameRoom, side: 'right', stroke, drawStroke: stroke });
  await noEvent(artist.socket, 'opponent_draw_preview');

  const preview = event(artist.socket, 'opponent_draw_preview');
  host.socket.emit('draw_preview', { room: gameRoom, side: 'left', stroke, drawStroke: stroke });
  assert.deepEqual(await preview, { side: 'left', stroke, strokeId: null });

  // Committed strokes remain role-gated and are shared as durable room state.
  const drawn = event(judge.socket, 'room_state', state => state.left.history.length === 1);
  host.socket.emit('draw', { room: gameRoom, side: 'left', drawStroke: stroke });
  assert.deepEqual((await drawn).left.history, [stroke]);

  const voting = event(judge.socket, 'round_status', status => status.phase === 'voting');
  assert.equal((await voting).prompt, round.prompt);
  const voteStatus = event(host.socket, 'vote_status', status => status.votesCast === 1);
  const ended = event(judge.socket, 'round_ended');
  judge.socket.emit('cast_vote', { room: gameRoom, vote: 'left' });
  assert.equal((await voteStatus).eligibleVoters, 1);
  const result = await ended;
  assert.equal(result.winner, 'left');
  assert.equal(result.leftVotes, 1);
  assert.equal(result.rightVotes, 0);
  assert.ok(result.displayUntil - Date.now() > 180, 'results should persist for a visible interval');

  // Rejoining within the reservation preserves the seat while applying a deliberate name update.
  host.socket.disconnect();
  const restoredHost = await join({ token: 'host-token', name: 'Host renamed by client', room: gameRoom });
  assert.equal(restoredHost.assignment.role, 'left');
  assert.equal(restoredHost.status.phase, 'results');
  assert.deepEqual(restoredHost.status.result, result);
  assert.equal(participant(restoredHost.snapshot, 'Host renamed by client').role, 'left');

  await noEvent(judge.socket, 'round_reset', 100);
  const reset = event(judge.socket, 'round_reset');
  assert.equal((await reset).phase, 'lobby');

  // Host control transfers while the original host is away, including across a result reset.
  const nextRound = event(judge.socket, 'round_started');
  restoredHost.socket.emit('start_round', { room: gameRoom });
  await event(restoredHost.socket, 'round_start_error', data => data.code === 'not_host');
  artist.socket.emit('start_round', { room: gameRoom });
  await nextRound;
  // Losing an artist during drawing aborts the round safely back to the lobby.
  const cancelled = event(judge.socket, 'round_reset');
  const lobbyStatus = event(judge.socket, 'round_status', status => status.phase === 'lobby');
  artist.socket.disconnect();
  assert.equal((await cancelled).reason, 'artist_disconnected');
  assert.equal((await lobbyStatus).phase, 'lobby');

  // Expiring a disconnected artist in a lobby promotes a judge; disconnecting the host transfers control.
  const promotionRoom = `promotion_${process.pid}`;
  const promoter = await join({ token: 'promoter-host', name: 'Promoter Host', room: promotionRoom });
  const departingArtist = await join({ token: 'promoter-artist', name: 'Departing Artist', room: promotionRoom });
  const reserveJudge = await join({ token: 'promoter-judge', name: 'Reserve Judge', room: promotionRoom });
  const promoted = event(promoter.socket, 'room_snapshot', snapshot =>
    snapshot.memberCount === 2 && participant(snapshot, 'Reserve Judge').role === 'right');
  departingArtist.socket.disconnect();
  const afterPromotion = await promoted;
  assert.equal(participant(afterPromotion, 'Promoter Host').isHost, true);
  assert.equal(participant(afterPromotion, 'Reserve Judge').role, 'right');

  const transferred = event(reserveJudge.socket, 'room_snapshot', snapshot =>
    participant(snapshot, 'Reserve Judge').isHost);
  promoter.socket.disconnect();
  const afterTransfer = await transferred;
  assert.equal(participant(afterTransfer, 'Reserve Judge').isHost, true);
  assert.equal(afterTransfer.hostId, participant(afterTransfer, 'Reserve Judge').id);

  console.log('PASS: lobby roster/names, host-only meaningful starts, capacity/invalid rooms, previews, results, reconnect, safe disconnect, promotion, and host transfer');
} finally {
  clients.forEach(socket => socket.disconnect());
  if (server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
}
