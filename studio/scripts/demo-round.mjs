// Plays one scripted round on a game server with three bots (two artists and
// a judge), so the reel pipeline can be tried end to end on a local server:
//
//   npm run demo-round -- http://localhost:5174
//
// It joins a private room, which never affects ratings.

import { io } from 'socket.io-client';
import { sampleCapture } from '../lib/sample.mjs';

const url = process.argv[2] ?? process.env.DRAWOFF_URL ?? 'http://localhost:5174';
const room = `game_demo-${Date.now().toString(36)}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function once(socket, name, predicate = () => true, timeout = 120_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${name}`)), timeout);
    const handler = (data) => {
      if (!predicate(data)) return;
      clearTimeout(timer);
      socket.off(name, handler);
      resolve(data);
    };
    socket.on(name, handler);
  });
}

async function bot(name) {
  const socket = io(url, { auth: { sessionId: `demo-${name}-${Date.now()}` }, reconnection: false });
  await once(socket, 'connect', () => true, 10_000);
  const assigned = once(socket, 'room_assigned');
  socket.emit('join_room', { roomId: room, displayName: name });
  return { socket, role: (await assigned).role };
}

const bots = [await bot('sketchwizard'), await bot('Bob'), await bot('Judge')];
const artist = (side) => bots.find((b) => b.role === side).socket;
const judge = bots.find((b) => b.role === 'judge').socket;
try {
  const started = once(judge, 'round_started');
  artist('left').emit('start_round', { room });
  const { durationMs, prompt } = await started;
  console.log(`Round started on ${url}: "${prompt}" (${durationMs / 1000}s). Drawing…`);

  // Replay the sample drawings, squeezed into this server's round length.
  const script = sampleCapture();
  const scale = (durationMs * 0.85) / script.drawingMs;
  const begin = Date.now();
  for (const event of script.events) {
    const wait = begin + event.t * scale - Date.now();
    if (wait > 0) await sleep(wait);
    const socket = artist(event.side);
    if (event.op === 'draw') socket.emit('draw', { room, side: event.side, drawStroke: event.stroke });
    else socket.emit(event.op, { room });
  }

  await once(judge, 'round_status', (status) => status.phase === 'voting');
  judge.emit('cast_vote', { room, vote: 'right' });
  await sleep(600);
  judge.emit('cast_vote', { room, vote: 'left' });
  const result = await once(judge, 'round_ended');
  console.log(`Round finished: winner ${result.winner}. Sync the studio to pick it up.`);
} finally {
  for (const b of bots) b.socket.disconnect();
}
