import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { io } from 'socket.io-client';

const port = 21000 + (process.pid % 1000);
const url = `http://localhost:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'drawoff-channels-'));
const file = `file:${join(dir, 'test.db')}`;
const ADMIN_KEY = 'test-admin-key-123456';
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: {
    ...process.env, PORT: String(port), NODE_ENV: 'test', GEMINI_API_KEY: '', ADMIN_KEY,
    TURSO_DATABASE_URL: file, TURSO_AUTH_TOKEN: '',
    ROUND_DURATION_MS: '300', VOTING_DURATION_MS: '300', AI_SCORING_WINDOW_MS: '60', RESULT_DISPLAY_MS: '250',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
server.stdout.on('data', chunk => { logs += String(chunk); });
server.stderr.on('data', chunk => { logs += String(chunk); });
const sockets = [];

function event(target, name, predicate = () => true, timeout = 10_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { target.off(name, handler); reject(new Error(`Timeout waiting for ${name}\n${logs}`)); }, timeout);
    function handler(data) { if (!predicate(data)) return; clearTimeout(timer); target.off(name, handler); resolve(data); }
    target.on(name, handler);
  });
}
const key = character => character.repeat(48);
const hash = character => createHash('sha256').update(key(character)).digest('hex');
const visit = async (character, landing = {}) => {
  const response = await fetch(`${url}/api/visit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerKey: key(character), path: '/', ...landing }),
  });
  assert.equal(response.status, 204);
};
const report = async (days = 0, admin = ADMIN_KEY) => fetch(`${url}/api/channels?days=${days}`, { headers: { Authorization: `Bearer ${admin}` } });
const channels = async days => Object.fromEntries((await (await report(days)).json()).channels.map(({ source, ...row }) => [source, row]));
async function enter(name, character, room) {
  const socket = io(url, { auth: { sessionId: `channel-${character}`, playerKey: key(character) }, autoConnect: false, reconnection: false });
  sockets.push(socket);
  const assigned = event(socket, 'room_assigned');
  socket.connect();
  await event(socket, 'connect');
  socket.emit('join_room', { room, displayName: name });
  await assigned;
  return socket;
}

try {
  await event(server.stdout, 'data', chunk => String(chunk).includes('Server running'));

  // Channel choice: tag, then invite link, then referrer. The first one sticks.
  await visit('a', { ref: 'TikTok', campaign: 'Clip 12' });
  await visit('a', { ref: 'reddit' });
  await visit('b', { referrer: 'https://old.reddit.com' });
  await visit('c', { path: '/game/game_ABC234', referrer: 'https://discord.com' });
  await visit('d', { referrer: 'https://notreddit.com' });
  await visit('e');
  await visit('f', { ref: 'twitter' });
  const bad = await fetch(`${url}/api/visit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"playerKey":"nope"}' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(await channels()).sort(), ['direct', 'invite', 'notreddit.com', 'reddit', 'tiktok', 'x']);
  assert.equal((await report(0, 'wrong-admin-key-123456')).status, 401);
  assert.equal((await fetch(`${url}/api/channels`)).status, 401);

  // A finished private round: one artist draws, one idles, one judge votes, one
  // does not. The voting judge ('9') never sent a visit.
  const room = `channels_${process.pid}`;
  const ann = await enter('Ann', 'a', room);
  await enter('Bob', 'b', room);
  const judge = await enter('Cy', '9', room);
  await enter('Dee', 'd', room);
  const started = event(ann, 'round_started');
  const voting = event(judge, 'round_status', status => status.phase === 'voting');
  const ended = event(judge, 'round_ended');
  ann.emit('start_round', { room });
  await started;
  ann.emit('draw', { room, side: 'left', drawStroke: { type: 'brush', colour: '#000000', width: 4, points: [{ x: 1, y: 1 }] } });
  await voting;
  judge.emit('cast_vote', { room, vote: 'left' });
  await ended;
  let now = await channels();
  for (let i = 0; i < 40 && !now.unknown; i++) { await new Promise(done => setTimeout(done, 25)); now = await channels(); }
  assert.deepEqual(now.tiktok, { visitors: 1, players: 1, returned: 0, rounds: 1, settledPlayers: 0, settledReturned: 0 });
  assert.equal(now.unknown.players, 1);
  assert.equal(now.reddit.players, 0, 'an artist who drew nothing did not play');
  assert.equal(now['notreddit.com'].players, 0, 'a judge who did not vote did not play');

  // Backdate to check returns: 'a' within the 3-day window, '9' after it.
  const db = createClient({ url: file });
  const ago = hours => Date.now() - hours * 3_600_000;
  for (const [character, first, back] of [['a', 100, 80], ['9', 100, 20]]) {
    const visitor = hash(character);
    await db.batch([
      { sql: 'DELETE FROM visits WHERE visitor = ?', args: [visitor] },
      { sql: 'UPDATE visitors SET first_seen_at = ? WHERE visitor = ?', args: [ago(first), visitor] },
      { sql: 'UPDATE plays SET played_at = ? WHERE visitor = ?', args: [ago(first), visitor] },
      { sql: 'INSERT INTO visits (visitor, at) VALUES (?, ?), (?, ?)', args: [visitor, ago(first), visitor, ago(back)] },
    ], 'write');
  }
  now = await channels();
  assert.deepEqual(now.tiktok, { visitors: 1, players: 1, returned: 1, rounds: 1, settledPlayers: 1, settledReturned: 1 });
  assert.deepEqual(now.unknown, { visitors: 1, players: 1, returned: 1, rounds: 1, settledPlayers: 1, settledReturned: 0 });
  assert.equal((await channels(1)).tiktok, undefined, 'the period filters by first visit');

  // A second page load minutes later is the same visit.
  await visit('e'); await visit('e');
  const { rows } = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM visits WHERE visitor = ?', args: [hash('e')] });
  assert.equal(Number(rows[0].n), 1);
  db.close();

  const { campaigns } = await (await report()).json();
  assert.deepEqual(campaigns.map(row => [row.source, row.campaign]), [['tiktok', 'clip-12']]);
  console.log('PASS: channel attribution, played, came back, admin access');
} finally {
  for (const socket of sockets) socket.disconnect();
  server.kill('SIGTERM');
  rmSync(dir, { recursive: true, force: true });
}
