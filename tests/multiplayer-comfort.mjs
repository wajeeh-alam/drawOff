import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';

/* The parts that keep a round alive for real people: countdown, held seats, early vote closing, auto-start, honest room codes. */
const port = 23000 + (process.pid % 1000);
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: {
    ...process.env, PORT: String(port), NODE_ENV: 'test', TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: '', GEMINI_API_KEY: '',
    COUNTDOWN_MS: '200', ROUND_DURATION_MS: '900', VOTING_DURATION_MS: '5000', AI_SCORING_WINDOW_MS: '60', RESULT_DISPLAY_MS: '4000',
    ARTIST_HOLD_MS: '500', VOTE_SETTLE_MS: '150', AUTO_START_MS: '250', RECONNECT_MS: '3000',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
server.stdout.on('data', chunk => { logs += chunk; });
server.stderr.on('data', chunk => { logs += chunk; });
const sockets = [];
function event(socket, name, predicate = () => true, timeout = 20_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(name, handler); reject(new Error(`Timeout waiting for ${name}\n${logs}`)); }, timeout);
    function handler(data) { if (!predicate(data)) return; clearTimeout(timer); socket.off(name, handler); resolve(data); }
    socket.on(name, handler);
  });
}
const stroke = { type: 'brush', colour: '#000000', width: 6, points: [{ x: 10, y: 10 }, { x: 90, y: 90 }] };
async function join(name, room, extra = {}) {
  const socket = io(`http://localhost:${port}`, { auth: { sessionId: `comfort-${name}` }, autoConnect: false, reconnection: false });
  sockets.push(socket);
  const player = { socket, name };
  socket.on('room_assigned', data => { player.role = data.role; player.room = data.roomId; });
  socket.on('room_state', data => { player.canvas = data; });
  socket.on('room_snapshot', data => { player.snapshot = data; });
  socket.on('round_status', data => { player.status = data; });
  const answer = Promise.race([event(socket, 'room_assigned'), event(socket, 'room_join_error')]);
  socket.connect();
  await event(socket, 'connect');
  if (room) socket.emit('join_room', { roomId: room, displayName: name, ...extra }); else socket.emit('find_match', { displayName: name });
  player.answer = await answer;
  return player;
}

try {
  await event(server.stdout, 'data', chunk => String(chunk).includes('Server running'), 30_000);

  // A mistyped code is an error, not a new empty room.
  assert.equal((await join('lost', 'game_ZZZZZZ', { mustExist: true })).answer.code, 'room_not_found');
  const room = 'game_ABC234';
  const ann = await join('Ann', room);
  const ben = await join('Ben', room, { mustExist: true });
  const cat = await join('Cat', room, { mustExist: true });
  assert.deepEqual([ann.role, ben.role, cat.role], ['left', 'right', 'judge']);

  // Nobody can draw during the countdown.
  const started = event(ann.socket, 'round_started');
  ann.socket.emit('start_round', { room });
  const round = await started;
  assert.ok(round.startsAt > Date.now() && round.endsAt - round.startsAt === 900);
  ann.socket.emit('draw', { room, side: 'left', drawStroke: stroke });
  await delay(60);
  assert.equal(ann.canvas.left.history.length, 0, 'strokes before the start are refused');
  await delay(Math.max(0, round.startsAt - Date.now()) + 30);
  for (const [player, side] of [[ann, 'left'], [ben, 'right']]) player.socket.emit('draw', { room, side, drawStroke: stroke });
  await delay(60);

  // A refresh keeps the seat, the drawing and the clock.
  let cancelled = false;
  cat.socket.on('round_cancelled', () => { cancelled = true; });
  ben.socket.disconnect();
  await delay(150);
  assert.equal(cat.snapshot.participants.find(person => person.displayName === 'Ben').connected, false);
  const back = await join('Ben', room, { mustExist: true });
  await delay(60);
  assert.equal(back.role, 'right');
  assert.equal(back.canvas.right.history.length, 1, 'the drawing survives');
  assert.equal(back.status.phase, 'drawing');
  assert.equal(cancelled, false);

  // Once every judge has voted, voting closes early.
  await event(cat.socket, 'round_status', status => status.phase === 'voting');
  const votingFrom = Date.now();
  const closing = event(cat.socket, 'voting_closing');
  const ended = event(cat.socket, 'round_ended');
  cat.socket.emit('cast_vote', { room, vote: 'right' });
  await closing;
  assert.equal((await ended).winner, 'right');
  assert.ok(Date.now() - votingFrom < 2_000, 'nobody waits out a finished vote');

  // Two artists who are done do not wait for the clock, and heckles are a fixed set.
  await delay(20);
  const again = event(cat.socket, 'round_started');
  for (const player of [ann, back, cat].filter(player => player.role !== 'judge')) player.socket.emit('start_round', { room });
  const quick = await again;
  await delay(Math.max(0, quick.startsAt - Date.now()) + 40);
  const heard = [];
  ann.socket.on('reaction', data => heard.push(data));
  const critic = [ann, back, cat].find(player => player.role === 'judge');
  critic.socket.emit('react', { room, side: 'left', word: 2 });
  critic.socket.emit('react', { room, side: 'left', word: '<b>' });
  [ann, back, cat].find(player => player.role === 'left').socket.emit('react', { room, side: 'left', word: 1 });
  const early = event(cat.socket, 'round_status', status => status.phase === 'voting');
  for (const player of [ann, back, cat].filter(player => player.role !== 'judge')) player.socket.emit('artist_done', { room, done: true });
  await early;
  assert.ok(Date.now() < quick.endsAt - 300, 'drawing ended early');
  assert.deepEqual(heard, [{ side: 'left', word: 2 }]);
  const second = event(cat.socket, 'round_ended');
  critic.socket.emit('cast_vote', { room, vote: 'left' });
  await second;

  // One artist cannot end the result for the other. Both can move on together.
  const rematch = event(cat.socket, 'round_started');
  const pair = [ann, back, cat].filter(player => player.role !== 'judge');
  pair[0].socket.emit('start_round', { room });
  await delay(80);
  assert.equal(cat.snapshot.onward.length, 1);
  assert.equal(cat.status.phase === 'drawing', false);
  pair[1].socket.emit('start_round', { room });
  await rematch;
  await delay(20);
  const quitter = [ann, back, cat].find(player => player.role === 'left');
  const watcher = [ann, back, cat].find(player => player !== quitter);
  const over = event(watcher.socket, 'round_cancelled');
  quitter.socket.disconnect();
  const reason = await over;
  assert.equal(reason.name, quitter.name);
  assert.equal(reason.reason, 'artist_disconnected');

  // Walking out on someone who has drawn hands them the round, unrated.
  const duo = [await join('Gil', 'game_WALKED'), await join('Hal', 'game_WALKED'), await join('Ida', 'game_WALKED')];
  const walk = event(duo[0].socket, 'round_started');
  duo[0].socket.emit('start_round', { room: 'game_WALKED' });
  await delay(Math.max(0, (await walk).startsAt - Date.now()) + 40);
  const [stays, goes] = ['left', 'right'].map(side => duo.find(player => player.role === side));
  stays.socket.emit('draw', { room: 'game_WALKED', side: 'left', drawStroke: stroke });
  await delay(40);
  const given = event(stays.socket, 'round_ended');
  goes.socket.emit('leave_room', () => {});
  const gift = await given;
  assert.deepEqual([gift.winner, gift.leftBy, gift.rated, gift.leftArtist.displayName, gift.rightArtist.displayName], ['left', goes.name, false, stays.name, goes.name]);

  // Strangers start without a host pressing anything, once per lively room.
  const crowd = [await join('Dee'), await join('Eli'), await join('Fay')];
  assert.equal(new Set(crowd.map(player => player.room)).size, 1);
  await event(crowd[0].socket, 'round_started');
  await event(crowd[0].socket, 'round_ended', undefined, 10_000);
  await event(crowd[0].socket, 'round_reset');
  await delay(400);
  assert.equal(crowd[0].status.phase, 'lobby', 'a room where nobody drew does not loop');
  assert.equal(crowd[0].snapshot.autoStartAt, null);

  console.log('PASS: countdown, held seats, early vote closing, rematch, auto-start, and unknown room codes');
} finally {
  for (const socket of sockets) socket.disconnect();
  server.kill('SIGTERM');
}
