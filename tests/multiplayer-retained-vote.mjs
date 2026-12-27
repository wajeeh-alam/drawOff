import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { io } from 'socket.io-client';

const port = 17000 + (process.pid % 500);
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: { ...process.env, PORT: String(port), NODE_ENV: 'test', TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: '', ROUND_DURATION_MS: '100', VOTING_DURATION_MS: '300', RESULT_DISPLAY_MS: '200', RECONNECT_MS: '1000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
server.stdout.on('data', chunk => { logs += String(chunk); });
server.stderr.on('data', chunk => { logs += String(chunk); });
const clients = [];
function event(socket, name, predicate = () => true, timeout = 4_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(name, handler); reject(new Error(`Timeout waiting for ${name}\n${logs}`)); }, timeout);
    function handler(data) { if (!predicate(data)) return; clearTimeout(timer); socket.off(name, handler); resolve(data); }
    socket.on(name, handler);
  });
}
async function join(token, name, room) {
  const socket = io(`http://localhost:${port}`, { auth: { sessionId: token }, autoConnect: false, reconnection: false });
  clients.push(socket);
  const connected = event(socket, 'connect'); socket.connect(); await connected;
  const assignment = event(socket, 'room_assigned');
  const status = event(socket, 'round_status');
  socket.emit('join_room', { room, displayName: name });
  return { socket, assignment: await assignment, status: await status };
}

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out\n${logs}`)), 8_000);
    server.stdout.on('data', chunk => { if (String(chunk).includes('Server running')) { clearTimeout(timer); resolve(); } });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited ${code}\n${logs}`)); });
  });
  const room = `retained_vote_${process.pid}`;
  const a = await join('retained-a', 'Retained A', room);
  const b = await join('retained-b', 'Retained B', room);
  const c = await join('retained-c', 'Retained C', room);
  const d = await join('retained-d', 'Retained D', room);
  assert.equal(b.assignment.role, 'right');
  assert.equal(d.assignment.role, 'judge');
  const started = event(c.socket, 'round_started');
  const voting = event(c.socket, 'round_status', status => status.phase === 'voting');
  a.socket.emit('start_round', { room });
  await started;
  await voting;
  // Wait for the server to count the vote; disconnecting at once can drop the packet.
  const counted = event(c.socket, 'vote_tally', tally => tally.leftVotes === 1);
  c.socket.emit('cast_vote', { room, vote: 'left' });
  await counted;
  const ended = event(a.socket, 'round_ended', result => result.leftVotes === 1 && result.rightVotes === 0);
  c.socket.disconnect();
  const result = await ended;
  assert.equal(result.leftVotes, 1);
  assert.equal(result.rightVotes, 0);
  console.log('PASS: retained disconnected judge vote counted exactly once through round deadline');
} finally {
  clients.forEach(socket => socket.disconnect());
  if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
}
