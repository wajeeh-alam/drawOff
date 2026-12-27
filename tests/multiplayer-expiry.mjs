import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { io } from 'socket.io-client';

const port = 17500 + (process.pid % 400);
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: { ...process.env, PORT: String(port), NODE_ENV: 'test', TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: '', ROUND_DURATION_MS: '100', VOTING_DURATION_MS: '1000', RESULT_DISPLAY_MS: '200', RECONNECT_MS: '300' },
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
  const assignment = event(socket, 'room_assigned'); const status = event(socket, 'round_status');
  socket.emit('join_room', { room, displayName: name });
  return { socket, assignment: await assignment, status: await status };
}

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out\n${logs}`)), 8_000);
    server.stdout.on('data', chunk => { if (String(chunk).includes('Server running')) { clearTimeout(timer); resolve(); } });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited ${code}\n${logs}`)); });
  });
  const room = `expiry_vote_${process.pid}`;
  const a = await join('expiry-a', 'Expiry A', room);
  await join('expiry-b', 'Expiry B', room);
  const c = await join('expiry-c', 'Expiry C', room);
  const d = await join('expiry-d', 'Expiry D', room);
  const started = event(c.socket, 'round_started');
  const voting = event(c.socket, 'round_status', status => status.phase === 'voting');
  a.socket.emit('start_round', { room }); await started;
  await voting;
  const received = event(d.socket, 'vote_status', status => status.votesCast === 1 && status.connectedVotes === 1 && status.eligibleVoters === 2);
  // Wait for the server to count the vote; disconnecting at once can drop the packet.
  const counted = event(c.socket, 'vote_tally', tally => tally.leftVotes === 1);
  c.socket.emit('cast_vote', { room, vote: 'left' });
  await counted;
  assert.deepEqual(await received, { votesCast: 1, connectedVotes: 1, eligibleVoters: 2 });
  const expired = event(d.socket, 'vote_status', status => status.votesCast === 0 && status.connectedVotes === 0 && status.eligibleVoters === 1);
  const ended = event(a.socket, 'round_ended', result => result.leftVotes === 0 && result.rightVotes === 0);
  c.socket.disconnect();
  assert.deepEqual(await expired, { votesCast: 0, connectedVotes: 0, eligibleVoters: 1 });
  await ended;
  console.log('PASS: expired disconnected judge vote removed before tally');
} finally {
  clients.forEach(socket => socket.disconnect());
  if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
}
