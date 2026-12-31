// Plays one private (unrated) round against a deployed server:
//   node tests/live.mjs https://your-app.up.railway.app
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const url = process.argv[2];
assert.ok(url, 'usage: node tests/live.mjs <url>');
const run = Date.now().toString(36);
const room = `live-${run}`;
const sockets = [];

function event(socket, name, timeout = 20_000, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${name}`)), timeout);
    const handler = data => {
      if (!predicate(data)) return;
      clearTimeout(timer);
      socket.off(name, handler);
      resolve(data);
    };
    socket.on(name, handler);
  });
}

async function join(name) {
  const socket = io(url, { auth: { sessionId: `${run}-${name}` }, transports: ['websocket'], reconnection: false });
  sockets.push(socket);
  await event(socket, 'connect');
  const assigned = event(socket, 'room_assigned');
  socket.emit('join_room', { room, displayName: name });
  await assigned;
  return socket;
}

try {
  const host = await join('ann');
  await join('bob');
  const judge = await join('cy');
  const started = event(judge, 'round_started');
  const voting = event(judge, 'round_status', 90_000, status => status.phase === 'voting');
  const ended = event(judge, 'round_ended', 130_000);
  host.emit('start_round', { room });
  await started;
  console.log('round started over WebSocket');
  await voting;
  judge.emit('cast_vote', { room, vote: 'left' });
  console.log('round ended:', JSON.stringify(await ended).slice(0, 400));
} finally {
  sockets.forEach(socket => socket.disconnect());
}
