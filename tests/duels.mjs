import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const port = 24000 + (process.pid % 1000);
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: { ...process.env, PORT: String(port), NODE_ENV: 'test', TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: '', GEMINI_API_KEY: '', RAILWAY_ENVIRONMENT_NAME: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
server.stderr.on('data', chunk => { logs += chunk; });
await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error(logs)), 30_000); server.stdout.on('data', chunk => { if (String(chunk).includes('Server running')) { clearTimeout(timer); resolve(); } }); });

const call = async (path, player, body) => {
  const response = await fetch(`http://localhost:${port}/api/duels${path}`, { method: body ? 'POST' : 'GET', headers: { 'x-player-key': player.repeat(48), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  return { status: response.status, data: response.status === 204 ? null : await response.json() };
};
const strokes = [{ type: 'brush', colour: '#1b1840', width: 10, from: 500, to: 1500, points: [[10, 10], [200, 220], [400, 100]] }];

try {
  // There is always an opponent, even on an empty database.
  const house = (await call('/opponent?word=rocket', 'a')).data;
  assert.equal(house.house, true);
  assert.equal(house.strokes, null);

  // A finished round becomes a duel, and its artist becomes someone's ghost.
  const made = await call('', 'a', { slug: 'rocket', name: 'Ann', strokes, opponentId: house.id });
  assert.equal(made.status, 201);
  assert.equal(made.data.left.name, 'Ann');
  assert.deepEqual(made.data.left.strokes, strokes);
  assert.equal(made.data.ai, null, 'no AI key, no verdict');
  assert.doesNotMatch(JSON.stringify(made.data), /player_key|a{48}|[a-f0-9]{64}/, 'keys stay private');
  assert.equal((await call(`/opponent?word=rocket&ghost=${made.data.left.id}`, 'b')).data.name, 'Ann');

  // Bad drawings are refused.
  for (const bad of [[], [{ ...strokes[0], points: [[9999, 0]] }], [{ ...strokes[0], from: 5, to: 1 }], [{ ...strokes[0], colour: 'url(x)"<' }], 'nope']) {
    assert.equal((await call('', 'a', { slug: 'rocket', name: 'Ann', strokes: bad, opponentId: 'pip' })).status, 400);
  }
  assert.equal((await call('', 'a', { slug: 'nonsense', name: 'Ann', strokes, opponentId: 'pip' })).status, 400);

  // One vote each. People's duels come before house duels, and never your own.
  assert.equal((await call('/next', 'b')).data.id, made.data.id);
  assert.notEqual((await call('/next', 'a')).data.id, made.data.id);
  assert.deepEqual((await call(`/${made.data.id}/vote`, 'b', { side: 'left' })).data, { leftVotes: 1, rightVotes: 0 });
  assert.deepEqual((await call(`/${made.data.id}/vote`, 'b', { side: 'right' })).data, { leftVotes: 1, rightVotes: 0 });
  assert.deepEqual((await call(`/${made.data.id}/vote`, 'c', { side: 'right' })).data, { leftVotes: 1, rightVotes: 1 });
  assert.equal((await call(`/${made.data.id}`, 'b')).data.vote, 'left');
  assert.notEqual((await call('/next', 'b')).data.id, made.data.id, 'a judged duel does not come back');

  // Signing renames your own drawing only, and nobody is called "You".
  assert.equal((await call(`/${made.data.id}/sign`, 'a', { name: 'You' })).status, 400);
  await call(`/${made.data.id}/sign`, 'b', { name: 'Thief' });
  assert.equal((await call(`/${made.data.id}`, 'c')).data.left.name, 'Ann');
  await call(`/${made.data.id}/sign`, 'a', { name: 'Annie' });
  assert.equal((await call(`/${made.data.id}`, 'c')).data.left.name, 'Annie');

  // A ghost keeps a record of the fights its artist missed.
  const revenge = (await call('', 'e', { slug: 'rocket', name: 'Eve', strokes, opponentId: made.data.left.id })).data;
  await call(`/${revenge.id}/vote`, 'f', { side: 'right' });
  assert.deepEqual((await call('/mine', 'a')).data, { duels: [{ id: made.data.id, word: 'Rocket', rival: made.data.right.name, leftVotes: 1, rightVotes: 1 }], ghost: { fights: 1, wins: 1, losses: 0, latest: { id: revenge.id, rival: 'Eve' } } });

  // Two reports remove a drawing everywhere.
  await call(`/${made.data.id}/report`, 'b', { side: 'left' });
  await call(`/${made.data.id}/report`, 'b', { side: 'left' });
  assert.equal((await call(`/${made.data.id}`, 'c')).status, 200, 'one person cannot remove a drawing');
  await call(`/${made.data.id}/report`, 'c', { side: 'left' });
  assert.equal((await call(`/${made.data.id}`, 'c')).status, 404);
  assert.notEqual((await call(`/opponent?word=rocket&ghost=${made.data.left.id}`, 'd')).data.name, 'Annie');

  // Sending the same drawing again after a lost connection does not make a second duel.
  const once = { id: 'ab'.repeat(16), slug: 'bear', name: 'Ann', strokes, opponentId: 'pip' };
  assert.equal((await call('', '9', once)).status, 201);
  assert.equal((await call('', '9', once)).data.id, once.id);
  assert.equal((await call('/mine', '9')).data.duels.length, 1);

  // Visitors behind the same CDN node are counted apart, by the address the edge reports.
  const left = async client => Number((await fetch(`http://localhost:${port}/api/duels/next`, { headers: { 'x-forwarded-for': '79.127.200.33', 'x-real-ip': client } })).headers.get('ratelimit-remaining'));
  assert.deepEqual([await left('203.0.113.1'), await left('203.0.113.1'), await left('203.0.113.2')], [119, 118, 119]);

  console.log('PASS: ghost opponents, saved duels, validation, one vote each, reports, private keys');
} finally { server.kill('SIGTERM'); }
