import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';

const port = 22000 + (process.pid % 1000);
const url = `http://localhost:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'drawoff-stats-'));
const file = `file:${join(dir, 'test.db')}`;
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: { ...process.env, PORT: String(port), NODE_ENV: 'test', GEMINI_API_KEY: '', TURSO_DATABASE_URL: file, TURSO_AUTH_TOKEN: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
server.stdout.on('data', chunk => { logs += String(chunk); });
server.stderr.on('data', chunk => { logs += String(chunk); });

const post = async (path, sessionId) => {
  const response = await fetch(`${url}/api/stats/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId }),
  });
  assert.equal(response.status, 200);
  return response.json();
};
const near = (actual, expected) => assert.ok(actual >= expected && actual <= expected + 3, `${actual} is not about ${expected}`);

try {
  for (let i = 0; !logs.includes('Server running'); i++) {
    assert.ok(i < 400, `Server did not start\n${logs}`);
    await new Promise(done => setTimeout(done, 50));
  }
  const db = createClient({ url: file });
  const idle = (id, seconds) => db.execute({ sql: 'UPDATE sessions SET last_seen_at = ? WHERE session_id = ?', args: [Date.now() - seconds * 1000, id] });

  let stats = await post('heartbeat', 'a');
  assert.deepEqual(stats, { visits: 1, totalPlaytimeSeconds: 0, activeUsers: 1 });

  await idle('a', 30);
  stats = await post('heartbeat', 'a');
  near(stats.totalPlaytimeSeconds, 30);
  assert.equal(stats.visits, 1);

  // Overlapping heartbeats credit the same 30 seconds once.
  await idle('a', 30);
  await Promise.all(Array.from({ length: 5 }, () => post('heartbeat', 'a')));
  stats = await (await fetch(`${url}/api/stats`)).json();
  near(stats.totalPlaytimeSeconds, 60);

  // Leaving is inactive at once; a refresh continues the visit.
  stats = await post('session/end', 'a');
  assert.equal(stats.activeUsers, 0);
  stats = await post('heartbeat', 'a');
  assert.equal(stats.activeUsers, 1);
  assert.equal(stats.visits, 1);

  // A tab that vanished for days adds no playtime when someone else arrives.
  const before = stats.totalPlaytimeSeconds;
  await idle('a', 4 * 86_400);
  stats = await post('visit', 'b');
  assert.deepEqual(stats, { visits: 2, totalPlaytimeSeconds: before, activeUsers: 1 });

  // Returning after the visit gap is a new visit.
  stats = await post('heartbeat', 'a');
  assert.deepEqual(stats, { visits: 3, totalPlaytimeSeconds: before, activeUsers: 2 });

  // Ending an unknown session changes nothing.
  assert.deepEqual(await post('session/end', 'nobody'), stats);
  db.close();
  console.log('PASS: visits, active now, playtime');
} finally {
  server.kill('SIGTERM');
  rmSync(dir, { recursive: true, force: true });
}
