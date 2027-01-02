// Bots that play private (unrated) rounds against each other on a running server:
//   node tests/bots.mjs <url> [rooms] [rounds]
// NO_AI=1 withholds the drawings, which loads the server without spending AI requests.
// Every third room also gets two judges. Nothing touches ratings or the leaderboard.
import { deflateSync, crc32 } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';

const [url, rooms = '4', rounds = '1'] = process.argv.slice(2);
if (!url) throw new Error('usage: node tests/bots.mjs <url> [rooms] [rounds]');
const run = Date.now().toString(36);
const random = (low, high) => low + Math.random() * (high - low);
const arc = (x, y, rx, ry, from = 0, to = Math.PI * 2) => Array.from({ length: 30 }, (_, i) => { const a = from + (to - from) * i / 29; return { x: x + Math.cos(a) * rx, y: y + Math.sin(a) * ry }; });

/** A wobbly animal face: enough for the AI judge to have an opinion. */
function doodle() {
  const x = random(420, 580), y = random(360, 420), r = random(130, 200), ear = random(40, 150);
  return [arc(x, y, r, r * .9), arc(x - r * .5, y - r, r * .25, ear), arc(x + r * .5, y - r, r * .25, ear), arc(x - r * .35, y - r * .15, 14, 18), arc(x + r * .35, y - r * .15, 14, 18), arc(x, y + r * .2, r * .4, r * .3, 0, Math.PI)]
    .map(points => ({ type: 'brush', colour: '#1b1840', width: 12, points: points.map(p => ({ x: Math.min(1000, Math.max(0, p.x)), y: Math.min(750, Math.max(0, p.y)) })) }));
}

/** The strokes as a real 500 x 375 grayscale PNG, which is what a browser would hand to the judge. */
function png(strokes) {
  const [w, h] = [500, 375], rows = Buffer.alloc((w + 1) * h, 255);
  for (let y = 0; y < h; y++) rows[y * (w + 1)] = 0;
  for (const { points } of strokes) for (let i = 1; i < points.length; i++) for (let t = 0; t <= 1; t += .04) {
    const cx = (points[i - 1].x + (points[i].x - points[i - 1].x) * t) / 2, cy = (points[i - 1].y + (points[i].y - points[i - 1].y) * t) / 2;
    for (let y = Math.floor(cy - 3); y <= cy + 3; y++) for (let x = Math.floor(cx - 3); x <= cx + 3; x++) if (x >= 0 && y >= 0 && x < w && y < h) rows[y * (w + 1) + 1 + x] = 20;
  }
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

const lag = [];
async function bot(room, index, log) {
  const socket = io(url, { auth: { sessionId: `bot-${run}-${room}-${index}` }, transports: ['websocket'] });
  const me = { socket, role: null, art: [] };
  socket.on('connect_error', error => log.errors.push(`connect: ${error.message}`));
  socket.on('room_join_error', error => log.errors.push(`join: ${error.code}`));
  socket.on('disconnect', reason => { if (reason !== 'io client disconnect') log.errors.push(`dropped: ${reason}`); });
  socket.on('room_assigned', data => { me.role = data.role; });
  // Artists draw at a human pace once the countdown is over.
  socket.on('round_started', async () => {
    if (me.role === 'judge') return;
    me.art = doodle();
    await delay(4_500);
    for (const stroke of me.art) {
      const sent = performance.now();
      socket.once('room_state', () => lag.push(performance.now() - sent));
      socket.emit('draw', { room, side: me.role, drawStroke: stroke });
      await delay(random(600, 1_800));
    }
    socket.emit('artist_done', { room, done: true });
  });
  let voted = 0;
  socket.on('round_status', status => {
    if (status.phase !== 'voting') { voted = 0; return; }
    if (me.role === 'judge' && !voted++) setTimeout(() => socket.emit('cast_vote', { room, vote: Math.random() < .5 ? 'left' : 'right' }), random(500, 4_000));
  });
  socket.on('request_drawings', () => { if (me.role !== 'judge' && !process.env.NO_AI) socket.emit('submit_drawing', { room, side: me.role, imageBase64: png(me.art) }); });
  const ready = new Promise((resolve, reject) => { socket.once('room_assigned', resolve); setTimeout(() => reject(new Error('never seated')), 20_000).unref(); });
  socket.on('connect', () => socket.emit('join_room', { roomId: room, displayName: `Bot ${room.slice(-4)}${'ABCD'[index]}` }));
  await ready;
  return me;
}

async function playRoom(number) {
  const room = `bots-${run}-${number}`, log = { room, results: [], errors: [] }, bots = [];
  try {
    for (let i = 0; i < (number % 3 === 2 ? 4 : 2); i++) bots.push(await bot(room, i, log));
    for (let round = 0; round < Number(rounds); round++) {
      const began = performance.now();
      const ended = new Promise((resolve, reject) => { bots[0].socket.once('round_ended', resolve); setTimeout(() => reject(new Error('round never ended')), 150_000).unref(); });
      const reset = new Promise(resolve => bots[0].socket.once('round_reset', resolve));
      bots[0].socket.emit('start_round', { room });
      const result = await ended;
      log.results.push({ seconds: Math.round((performance.now() - began) / 1000), winner: result.winner, votes: `${result.leftVotes}-${result.rightVotes}`, ai: result.aiError ?? `${result.leftScore}-${result.rightScore}` });
      if (round + 1 < Number(rounds)) { await reset; await delay(300); }
    }
  } catch (error) { log.errors.push(error.message); }
  bots.forEach(({ socket }) => { socket.emit('leave_room'); setTimeout(() => socket.disconnect(), 300); });
  return log;
}

const logs = await Promise.all(Array.from({ length: Number(rooms) }, (_, i) => delay(i * 150).then(() => playRoom(i))));
for (const { room, results, errors } of logs) console.log(room.slice(-3), results.map(r => `${r.winner} votes ${r.votes} ai ${r.ai} ${r.seconds}s`).join(' | '), errors.length ? `ERRORS ${errors.join('; ')}` : '');
const finished = logs.flatMap(log => log.results), sorted = lag.sort((a, b) => a - b);
const failed = logs.some(log => log.errors.length), noAi = process.env.NO_AI ? 0 : finished.filter(r => !/^\d+-\d+$/.test(r.ai)).length;
console.log(`${finished.length}/${Number(rooms) * Number(rounds)} rounds finished, ${noAi} without an AI verdict, stroke round trip ${Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0)} ms typical, ${Math.round(sorted[Math.floor(sorted.length * .95)] ?? 0)} ms slow`);
process.exit(failed || noAi || finished.length < Number(rooms) * Number(rounds) ? 1 : 0);
