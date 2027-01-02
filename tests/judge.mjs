// A live round judged by a stand-in for Google's API: both drawings go out in
// one request, a used-up model hands over to the next, and marks become scores.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const calls = [];
const google = createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    const model = /models\/([^:]+):/.exec(req.url)?.[1];
    const parts = JSON.parse(body).contents[0].parts;
    calls.push({ model, images: parts.filter(part => part.inlineData).length });
    res.setHeader('content-type', 'application/json');
    if (model === 'used-up') { res.statusCode = 429; res.end(JSON.stringify({ error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } })); return; }
    const text = JSON.stringify({
      a: { shows: 'a boat', likeness: 9, craft: 8, spark: 5, comment: 'that sun is rather rectangular' },
      b: { shows: 'a cactus', likeness: 0, craft: 8, spark: 4, comment: 'Took a wrong turn at the desert.' },
    });
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }));
  });
});
google.listen(0, '127.0.0.1');
await once(google, 'listening');

const port = 19000 + (process.pid % 1000);
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: {
    ...process.env, PORT: String(port), NODE_ENV: 'test', TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: '',
    GEMINI_API_KEY: 'test', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${google.address().port}`, SCORING_MODEL: 'used-up,stand-in',
    ROUND_DURATION_MS: '100', VOTING_DURATION_MS: '100', AI_ONLY_SCORING_WINDOW_MS: '8000', RESULT_DISPLAY_MS: '100',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { logs += chunk; });
const sockets = [];
const next = (socket, name, ok = () => true) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${name}\n${logs}`)), 15_000);
  socket.on(name, function handler(data) { if (!ok(data)) return; clearTimeout(timer); socket.off(name, handler); resolve(data); });
});
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

try {
  while (!logs.includes('Server running')) { assert.equal(server.exitCode, null, logs); await new Promise(resolve => setTimeout(resolve, 50)); }
  const room = `judge_${process.pid}`, artists = [];
  for (const name of ['One', 'Two']) {
    const socket = io(`http://localhost:${port}`, { auth: { sessionId: `judge-${name}` }, reconnection: false });
    sockets.push(socket);
    await next(socket, 'connect');
    const assigned = next(socket, 'room_assigned');
    socket.emit('join_room', { roomId: room, displayName: name });
    artists.push({ socket, side: (await assigned).role });
  }
  const play = async senders => {
    const ended = next(sockets[0], 'round_ended');
    const asked = next(sockets[0], 'request_drawings');
    sockets[0].emit('start_round', { room });
    await asked;
    for (const { socket, side } of senders) socket.emit('submit_drawing', { room, side, imageBase64: png });
    return ended;
  };

  const result = await play(artists);
  assert.deepEqual(calls, [{ model: 'used-up', images: 2 }, { model: 'stand-in', images: 2 }]);
  assert.equal(result.leftScore, 79);
  assert.equal(result.rightScore, 13, 'a good picture of the wrong thing stays low');
  assert.equal(result.leftReasoning, 'That sun is rather rectangular.');
  assert.deepEqual(result.rightMarks, { likeness: 0, craft: 8, spark: 4 });
  assert.equal(result.winner, 'left');
  assert.equal(result.aiError, null);

  // One artist never sends: the other is still judged, and the used-up model is skipped.
  await next(sockets[0], 'round_reset');
  calls.length = 0;
  const alone = await play(artists.slice(0, 1));
  assert.deepEqual(calls, [{ model: 'stand-in', images: 1 }]);
  assert.match(alone.aiError, /no_submission/);
  console.log('PASS: one request per round, model handover, and marks to scores');
} finally {
  for (const socket of sockets) socket.disconnect();
  server.kill('SIGTERM');
  google.close();
}
