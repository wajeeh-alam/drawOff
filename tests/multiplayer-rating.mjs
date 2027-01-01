import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';

const port = 19000 + (process.pid % 1000);
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: {
    ...process.env, PORT: String(port), NODE_ENV: 'test', GEMINI_API_KEY: '',
    TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: '',
    ROUND_DURATION_MS: '700', VOTING_DURATION_MS: '400', AI_SCORING_WINDOW_MS: '60', RESULT_DISPLAY_MS: '250',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
server.stdout.on('data', chunk => { logs += String(chunk); });
server.stderr.on('data', chunk => { logs += String(chunk); });
const sockets = [];

function event(socket, name, predicate = () => true, timeout = 20_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(name, handler); reject(new Error(`Timeout waiting for ${name}\n${logs}`)); }, timeout);
    function handler(data) { if (!predicate(data)) return; clearTimeout(timer); socket.off(name, handler); resolve(data); }
    socket.on(name, handler);
  });
}
const key = character => character.repeat(48);
let session = 0;

/** Joins matchmaking, or the given private room. Tracks the current role. */
async function join(displayName, playerKey, room) {
  const socket = io(`http://localhost:${port}`, { auth: { sessionId: `rating-${session++}`, playerKey }, autoConnect: false, reconnection: false });
  sockets.push(socket);
  const player = { socket, displayName };
  socket.on('room_assigned', data => { player.role = data.role; player.room = data.roomId; player.id = data.playerId; });
  socket.on('room_snapshot', data => { player.snapshot = data; });
  socket.on('round_started', () => { if (!player.blank && (player.role === 'left' || player.role === 'right')) socket.emit('draw', { room: player.room, side: player.role, drawStroke: { type: 'brush', colour: '#000000', width: 6, points: [{ x: 10, y: 10 }, { x: 90, y: 90 }] } }); });
  const assigned = event(socket, 'room_assigned');
  socket.connect();
  await event(socket, 'connect');
  if (room) socket.emit('join_room', { roomId: room, displayName }); else socket.emit('find_match', { displayName });
  await assigned;
  return player;
}
const by = (players, role) => players.find(player => player.role === role);

/** Plays one round; every judge votes for `winner`. */
async function play(players, host, winner) {
  const voting = event(host.socket, 'round_status', status => status.phase === 'voting');
  const ended = event(host.socket, 'round_ended');
  host.socket.emit('start_round', { room: host.room });
  await voting;
  const names = { left: by(players, 'left').displayName, right: by(players, 'right').displayName };
  for (const judge of players.filter(player => player.role === 'judge')) if (winner) judge.socket.emit('cast_vote', { room: judge.room, vote: winner });
  return { names, result: await ended };
}
const leaderboard = async () => (await (await fetch(`http://localhost:${port}/api/leaderboard`)).json()).players;
async function expectNoRating(socket, action) {
  let received;
  const handler = data => { received = data; };
  socket.on('rating_update', handler);
  const value = await action();
  await delay(120);
  socket.off('rating_update', handler);
  assert.equal(received, undefined, `unexpected rating_update ${JSON.stringify(received)}`);
  return value;
}
const leaveAll = async players => { for (const player of players) await new Promise(done => player.socket.emit('leave_room', done)); };

try {
  await event(server.stdout, 'data', chunk => String(chunk).includes('Server running'), 30_000);

  // A public round is rated once, and only hashes of keys are used.
  const players = [await join('Ann', key('a')), await join('Ben', key('b')), await join('Cat', key('c'))];
  const [host] = players;
  const updated = event(host.socket, 'rating_update');
  const first = await play(players, host, 'left');
  assert.equal(first.result.rated, true);
  const update = await updated;
  assert.deepEqual(update.ratings.map(({ displayName, before, rating, delta }) => ({ displayName, before, rating, delta })), [
    { displayName: first.names.left, before: 1000, rating: 1020, delta: 20 },
    { displayName: first.names.right, before: 1000, rating: 980, delta: -20 },
  ]);
  await event(host.socket, 'round_reset');
  assert.equal(host.snapshot.participants.find(person => person.displayName === first.names.left).rating, 1020);
  assert.doesNotMatch(JSON.stringify([host.snapshot, update]), /ratingKey|a{48}|[a-f0-9]{64}/, 'keys must stay private');
  assert.deepEqual(await leaderboard(), [], 'players need three rounds to be ranked');

  // An unjudged round changes nothing.
  const unjudged = await expectNoRating(host.socket, () => play(players, host, null));
  assert.equal(unjudged.result.rated, false);
  await delay(250);

  // Neither does a round in which an artist left the canvas blank.
  for (const player of players) player.blank = true;
  const blank = await expectNoRating(host.socket, () => play(players, host, 'left'));
  assert.equal(blank.result.rated, false);
  assert.equal(blank.result.winner, 'left', 'a blank round still has a winner');
  for (const player of players) player.blank = false;
  await delay(250);

  for (let round = 0; round < 6; round++) {
    const settled = event(host.socket, 'rating_update');
    const reset = event(host.socket, 'round_reset');
    await play(players, host, 'left');
    await settled; await reset; await delay(20);
  }
  const board = await leaderboard();
  assert.ok(board.length >= 2 && board.every((row, i) => row.rank === i + 1 && row.games >= 3));
  assert.deepEqual(board.map(row => row.rating), board.map(row => row.rating).toSorted((a, b) => b - a));
  assert.ok(board.every(row => !('player_key' in row) && !('key' in row)));

  // Quitting while drawing is free; quitting once voting is open is a loss.
  const started = event(host.socket, 'round_started');
  host.socket.emit('start_round', { room: host.room });
  await started;
  const early = by(players, 'left');
  const watcher = players.find(player => player !== early);
  await expectNoRating(watcher.socket, () => leaveAll([early]));
  await leaveAll(players.filter(player => player !== early));

  const group = [await join('Dee', key('d')), await join('Eli', key('e')), await join('Fay', key('f'))];
  const voting = event(group[0].socket, 'round_status', status => status.phase === 'voting');
  group[0].socket.emit('start_round', { room: group[0].room });
  await voting;
  const quitter = by(group, 'right');
  const forfeit = event(by(group, 'judge').socket, 'rating_update');
  quitter.socket.disconnect();
  const penalty = await forfeit;
  assert.equal(penalty.forfeit, true);
  assert.equal(penalty.ratings.find(change => change.displayName === quitter.displayName).delta, -20);
  await leaveAll(group.filter(player => player !== quitter));

  // Private rooms, and one browser on both sides, are never rated.
  const friends = [];
  for (const [name, letter] of [['Gus', '1'], ['Hal', '2'], ['Ivy', '3']]) friends.push(await join(name, key(letter), `rating_${process.pid}`));
  assert.equal((await expectNoRating(friends[0].socket, () => play(friends, friends[0], 'left'))).result.rated, false);
  await leaveAll(friends);
  const twins = [await join('Jo', key('9')), await join('Jo 2', key('9')), await join('Kim', key('8'))];
  assert.equal((await expectNoRating(twins[0].socket, () => play(twins, twins[0], 'left'))).result.rated, false);
  await leaveAll(twins);

  console.log('PASS: rated public rounds, privacy, leaderboard, forfeits, unrated private and same-player rounds');
} finally {
  for (const socket of sockets) socket.disconnect();
  server.kill('SIGTERM');
}
