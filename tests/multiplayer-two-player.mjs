import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { deflateSync, crc32 } from 'node:zlib';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';

/** A valid 1x1 PNG whose text chunk tells the stub Gemini how to answer. */
function png(answer) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])),
    chunk('tEXt', Buffer.from(`answer\0<${answer}>`)),
    chunk('IDAT', deflateSync(Buffer.from([0, 0]))),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const gemini = createServer(async (request, response) => {
  let body = '';
  for await (const part of request) body += part;
  // Drawings come in order, each after a line that names it.
  const parts = JSON.parse(body).contents[0].parts;
  const answers = parts.flatMap((part, i) => part.inlineData ? [[/Drawing (\w)/.exec(parts[i - 1].text)[1].toLowerCase(), /<(\w+)>/.exec(Buffer.from(part.inlineData.data, 'base64').toString('latin1'))[1]]] : []);
  response.setHeader('content-type', 'application/json');
  if (answers.some(([, answer]) => answer === 'fail')) { response.statusCode = 400; response.end('{"error":{"code":400,"message":"stub failure"}}'); return; }
  response.end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify(Object.fromEntries(answers.map(([letter, answer]) => [letter, { shows: 'a stub', likeness: answer / 10, craft: answer / 10, spark: answer / 10, comment: 'Stub.' }]))) }] } }] }));
});
await new Promise(resolve => gemini.listen(0, resolve));

const port = 20000 + (process.pid % 1000);
const server = spawn(process.execPath, ['--loader', 'ts-node/esm', 'index.ts'], {
  cwd: new URL('../server/', import.meta.url),
  env: {
    ...process.env, PORT: String(port), NODE_ENV: 'test', TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: '',
    GEMINI_API_KEY: 'stub', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${gemini.address().port}`,
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    ROUND_DURATION_MS: '700', VOTING_DURATION_MS: '400', AI_SCORING_WINDOW_MS: '3000', AI_ONLY_SCORING_WINDOW_MS: '3000', RESULT_DISPLAY_MS: '150',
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
async function join(name, letter, room) {
  const socket = io(`http://localhost:${port}`, { auth: { sessionId: `two-${name}`, playerKey: letter.repeat(48) }, autoConnect: false, reconnection: false });
  sockets.push(socket);
  const player = { socket, name, phases: [] };
  socket.on('room_assigned', data => { player.role = data.role; player.room = data.roomId; });
  socket.on('room_snapshot', data => { player.snapshot = data; });
  socket.on('round_status', data => player.phases.push(data.phase));
  socket.on('request_drawings', () => { if (player.answer) socket.emit('submit_drawing', { room: player.room, side: player.role, imageBase64: png(player.answer) }); });
  socket.on('round_started', () => { if (player.role === 'left' || player.role === 'right') socket.emit('draw', { room: player.room, side: player.role, drawStroke: { type: 'brush', colour: '#000000', width: 6, points: [{ x: 10, y: 10 }, { x: 90, y: 90 }] } }); });
  const assigned = event(socket, 'room_assigned');
  socket.connect();
  await event(socket, 'connect');
  if (room) socket.emit('join_room', { roomId: room, displayName: name }); else socket.emit('find_match', { displayName: name });
  await assigned;
  return player;
}
async function play(a, b, answerA, answerB, during = async () => {}) {
  Object.assign(a, { answer: answerA, phases: [] }); Object.assign(b, { answer: answerB, phases: [] });
  const [started, ended, reset] = [event(a.socket, 'round_started'), event(a.socket, 'round_ended'), event(a.socket, 'round_reset')];
  const roles = { [a.role]: a.name, [b.role]: b.name };
  a.socket.emit('start_round', { room: a.room });
  await started; await during();
  const result = await ended;
  await reset; await delay(60);
  return { result, winner: result.winner === 'tie' ? 'tie' : roles[result.winner] };
}

try {
  await event(server.stdout, 'data', chunk => String(chunk).includes('Server running'), 30_000);
  const ann = await join('Ann', 'a');
  const ben = await join('Ben', 'b');
  await delay(50);
  assert.equal(ann.snapshot.aiJudge, true);

  // Two artists, no judge: the AI alone decides, and voting is skipped.
  const rated = event(ann.socket, 'rating_update');
  const first = await play(ann, ben, '80', '40');
  assert.equal(first.winner, 'Ann');
  assert.deepEqual([first.result.judged, first.result.rated, first.result.aiError], [true, true, null]);
  assert.ok(ann.phases.includes('scoring') && !ann.phases.includes('voting'), `phases ${ann.phases}`);
  assert.equal((await rated).ratings.find(change => change.displayName === 'Ann').delta, 20);
  assert.equal((await play(ann, ben, '30', '90')).winner, 'Ben');

  // An equal score is a real, rated tie.
  const tie = await play(ann, ben, '50', '50');
  assert.deepEqual([tie.winner, tie.result.judged, tie.result.rated], ['tie', true, true]);

  // A failed request must not lose the round for that player.
  const outage = await play(ann, ben, 'fail', '40');
  assert.deepEqual([outage.winner, outage.result.judged, outage.result.rated], ['tie', false, false]);
  assert.match(outage.result.aiError, /api_error/);

  // Withholding a drawing is a loss, not a way to dodge one.
  assert.equal((await play(ann, ben, null, '10')).winner, 'Ben');

  // Someone who arrives while the artists draw becomes a judge and votes.
  let cat;
  const joined = await play(ann, ben, '40', '45', async () => {
    cat = await join('Cat', 'c', ann.room);
    assert.equal(cat.role, 'judge');
    await event(cat.socket, 'round_status', status => status.phase === 'voting');
    const counted = event(cat.socket, 'vote_tally', tally => tally.leftVotes + tally.rightVotes === 1);
    cat.socket.emit('cast_vote', { room: cat.room, vote: ben.role });
    await counted;
  });
  assert.equal(joined.winner, 'Ben');
  assert.equal(joined.result.leftVotes + joined.result.rightVotes, 2, 'one human vote plus one AI vote');
  // One judge against the AI is level on votes, and the person decides.
  const [dot, eli] = [await join('Dot', 'd', 'game_TIEBRK'), await join('Eli', 'e', 'game_TIEBRK')];
  const fay = await join('Fay', 'f', 'game_TIEBRK');
  const overruled = await play(dot, eli, '90', '10', async () => {
    await event(fay.socket, 'round_status', status => status.phase === 'voting');
    fay.socket.emit('cast_vote', { room: fay.room, vote: eli.role });
  });
  assert.equal(overruled.winner, 'Eli');
  assert.deepEqual([overruled.result.leftVotes, overruled.result.rightVotes], [1, 1]);
  // A judge who closed the tab leaves nobody to vote, so voting is skipped.
  dot.phases = [];
  const emptied = await play(dot, eli, '70', '20', async () => { fay.socket.disconnect(); });
  assert.equal(emptied.winner, 'Dot');
  assert.ok(!dot.phases.includes('voting'), `phases ${dot.phases}`);
  console.log('PASS: two-player AI judging, ties, outages, withheld drawings, and late judges');
} finally {
  for (const socket of sockets) socket.disconnect();
  server.kill('SIGTERM');
  gemini.close();
}
