import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const port = 18000 + (process.pid % 1000);
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: {
    ...process.env,
    PORT: String(port),
    NODE_ENV: 'test',
    GEMINI_API_KEY: '',
    TURSO_DATABASE_URL: 'file::memory:',
    TURSO_AUTH_TOKEN: '',
    ROUND_DURATION_MS: '100',
    VOTING_DURATION_MS: '120',
    AI_SCORING_WINDOW_MS: '500',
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

async function join(room, token, displayName) {
  const socket = io(`http://localhost:${port}`, { auth: { sessionId: token }, autoConnect: false, reconnection: false });
  sockets.push(socket);
  const connected = event(socket, 'connect');
  socket.connect();
  await connected;
  const assigned = event(socket, 'room_assigned');
  socket.emit('join_room', { roomId: room, displayName });
  return { socket, assignment: await assigned };
}

// A minimal valid PNG. Image validation intentionally checks size and magic
// bytes; with no API key the scorer returns its safe api_error fallback.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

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

  const room = `ai_${process.pid}`;
  const left = await join(room, 'ai-left', 'AI Left');
  const right = await join(room, 'ai-right', 'AI Right');
  const judge = await join(room, 'ai-judge', 'AI Judge');

  const drawingRequests = [event(left.socket, 'request_drawings'), event(right.socket, 'request_drawings')];
  const voting = event(judge.socket, 'round_status', status => status.phase === 'voting');
  left.socket.emit('start_round', { room });
  await voting;

  const tally = event(judge.socket, 'vote_tally', value => value.leftVotes === 1);
  judge.socket.emit('cast_vote', { room, vote: 'left' });
  assert.deepEqual(await tally, { leftVotes: 1, rightVotes: 0 });

  await Promise.all(drawingRequests);
  const ended = event(judge.socket, 'round_ended');
  left.socket.emit('submit_drawing', { room, side: left.assignment.role, imageBase64: png });
  right.socket.emit('submit_drawing', { room, side: right.assignment.role, imageBase64: png });
  const result = await ended;

  assert.equal(result.winner, 'left');
  assert.equal(result.leftVotes, 1);
  assert.equal(result.rightVotes, 0);
  assert.equal(result.leftScore, 0);
  assert.equal(result.rightScore, 0);
  assert.match(result.aiError, /left: api_error/);
  assert.match(result.aiError, /right: api_error/);
  console.log('PASS: live tallies, snapshot collection, and safe AI fallback');
} finally {
  for (const socket of sockets) socket.disconnect();
  server.kill('SIGTERM');
}
