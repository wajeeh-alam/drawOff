import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const port = 19000 + (process.pid % 1000);
const token = 'test-reels-token-0123456789';
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: {
    ...process.env,
    PORT: String(port),
    NODE_ENV: 'test',
    GEMINI_API_KEY: '',
    TURSO_DATABASE_URL: 'file::memory:',
    TURSO_AUTH_TOKEN: '',
    REELS_TOKEN: token,
    ROUND_DURATION_MS: '800',
    VOTING_DURATION_MS: '400',
    AI_SCORING_WINDOW_MS: '100',
    RESULT_DISPLAY_MS: '150',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let logs = '';
server.stdout.on('data', chunk => { logs += String(chunk); });
server.stderr.on('data', chunk => { logs += String(chunk); });
const sockets = [];

function event(socket, name, predicate = () => true, timeout = 5_000) {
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

async function join(room, sessionId, displayName) {
  const socket = io(`http://localhost:${port}`, { auth: { sessionId }, autoConnect: false, reconnection: false });
  sockets.push(socket);
  const connected = event(socket, 'connect');
  socket.connect();
  await connected;
  const assigned = event(socket, 'room_assigned');
  socket.emit('join_room', { roomId: room, displayName });
  return { socket, assignment: await assigned };
}

const rounds = (headers = {}) => fetch(`http://localhost:${port}/api/reels/rounds?after=0`, { headers });
const stroke = (x) => ({ type: 'brush', colour: '#222222', width: 8, points: [{ x, y: 100 }, { x: x + 50, y: 150.123 }] });

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out\n${logs}`)), 8_000);
    server.stdout.on('data', chunk => {
      if (String(chunk).includes('Server running')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Server exited ${code}\n${logs}`));
    });
  });

  assert.equal((await rounds()).status, 401);
  assert.equal((await rounds({ authorization: 'Bearer wrong-token-wrong-token!!' })).status, 401);
  const auth = { authorization: `Bearer ${token}` };
  assert.deepEqual((await (await rounds(auth)).json()).rounds, []);

  const room = `reels_${process.pid}`;
  const left = await join(room, 'reel-left', 'Lefty');
  const right = await join(room, 'reel-right', 'Righty');
  const judge = await join(room, 'reel-judge', 'Judge');
  const roomStates = (count) => event(judge.socket, 'room_state', (state) => state.left.history.length + state.right.history.length === count);

  const started = event(judge.socket, 'round_started');
  left.socket.emit('start_round', { room });
  const { prompt } = await started;

  let drawn = roomStates(1);
  left.socket.emit('draw', { room, side: 'left', drawStroke: stroke(10) });
  await drawn;
  drawn = roomStates(2);
  left.socket.emit('draw', { room, side: 'left', drawStroke: stroke(200) });
  await drawn;
  drawn = roomStates(3);
  right.socket.emit('draw', { room, side: 'right', drawStroke: stroke(400) });
  await drawn;
  const undone = event(judge.socket, 'room_state', (state) => state.left.index === 0);
  left.socket.emit('undo', { room });
  await undone;
  // An undo with nothing left to undo is ignored and not recorded.
  right.socket.emit('undo', { room });
  await event(judge.socket, 'room_state', (state) => state.right.index === -1);
  right.socket.emit('undo', { room });

  await event(judge.socket, 'round_status', (status) => status.phase === 'voting');
  const tallied = event(judge.socket, 'vote_tally', (tally) => tally.leftVotes === 1);
  judge.socket.emit('cast_vote', { room, vote: 'right' });
  judge.socket.emit('cast_vote', { room, vote: 'left' });
  await tallied;
  const result = await event(judge.socket, 'round_ended');

  let captured = [];
  for (let attempt = 0; attempt < 20 && captured.length === 0; attempt += 1) {
    captured = (await (await rounds(auth)).json()).rounds;
    if (captured.length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(captured.length, 1);
  const [capture] = captured;
  assert.equal(capture.version, 1);
  assert.equal(capture.prompt, prompt);
  assert.equal(capture.visibility, 'private');
  assert.deepEqual(capture.left, { name: 'Lefty' });
  assert.deepEqual(capture.right, { name: 'Righty' });
  assert.equal(capture.drawingMs, 800);
  assert.deepEqual(capture.events.map((e) => `${e.side}:${e.op}`), ['left:draw', 'left:draw', 'right:draw', 'left:undo', 'right:undo']);
  assert.equal(capture.events[0].stroke.points[1].y, 150.1, 'points are rounded to one decimal');
  assert.ok(capture.events.every((e, i) => e.t >= 0 && (i === 0 || e.t >= capture.events[i - 1].t)));
  assert.deepEqual(capture.votes.map((v) => `${v.voter}:${v.vote}`), ['1:right', '1:left']);
  assert.ok(capture.votes[0].t >= capture.votingStartsAt - 50);
  assert.equal(capture.result.winner, result.winner);
  assert.equal(capture.result.leftVotes, 1);
  assert.equal(capture.result.leftScore, null, 'failed AI scores are stored as null');

  const later = await (await fetch(`http://localhost:${port}/api/reels/rounds?after=${capture.createdAt}`, { headers: auth })).json();
  assert.deepEqual(later.rounds, []);
  console.log('PASS: rounds are captured with timed strokes, undo, and votes for the reel studio');
} finally {
  for (const socket of sockets) socket.disconnect();
  server.kill('SIGTERM');
}
