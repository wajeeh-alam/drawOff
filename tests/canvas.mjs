import assert from 'node:assert/strict';
import { canvasPoint, redrawCanvas } from '../src/utils/canvasUtils.ts';
import { formatRoomCode, isValidRoomCode, normaliseRoomId } from '../src/utils/roomCode.ts';

const opaqueRoom = 'game_3fe6e7e1-05ba-43b4_a4df-90c942987e11';
assert.equal(normaliseRoomId(formatRoomCode(opaqueRoom)), opaqueRoom, 'long room IDs round-trip without truncation');
assert.equal(normaliseRoomId('ABCD 123'), 'game_ABCD123', 'spaced short display codes round-trip');
assert.equal(normaliseRoomId('GAME_a-b_c'), 'game_a-b_c', 'manual prefix is normalized without changing its opaque suffix');
assert.equal(isValidRoomCode('3fe6e7e1-05ba-43b4_a4df-90c942987e11'), true);
assert.equal(isValidRoomCode('bad code!'), false);

for (const width of [320, 768, 1200]) {
  assert.deepEqual(canvasPoint(10 + width / 2, 20 + width * .75 / 2, { left: 10, top: 20, width, height: width * .75 }), { x: 500, y: 375 });
}
assert.deepEqual(canvasPoint(-10, 900, { left: 0, top: 0, width: 1000, height: 750 }), { x: 0, y: 750 });
const calls = [];
const ctx = new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]), set: (target, name, value) => { calls.push([name, value]); target[name] = value; return true; } });
redrawCanvas({ width: 640, height: 480, getContext: () => ctx }, [{ type: 'eraser', colour: '#000000', width: 10, points: [{ x: 50, y: 50 }] }], 0);
assert.ok(calls.some(call => call[0] === 'clearRect'));
assert.ok(calls.some(call => call[0] === 'arc'));
assert.ok(calls.some(call => call[0] === 'globalCompositeOperation' && call[1] === 'destination-out'));
assert.deepEqual(calls.at(-1), ['globalCompositeOperation', 'source-over']);

const historyCalls = [];
const historyContext = new Proxy({}, { get: (_, name) => (...args) => historyCalls.push([name, ...args]), set: (target, name, value) => { historyCalls.push([name, value]); target[name] = value; return true; } });
const history = [
  { type: 'brush', colour: '#123456', width: 4, points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] },
  { type: 'eraser', colour: '#000000', width: 8, points: [{ x: 5, y: 6 }] },
];
redrawCanvas({ width: 1000, height: 750, getContext: () => historyContext }, history, 0);
assert.equal(historyCalls.filter(call => call[0] === 'beginPath').length, 1, 'future strokes are excluded by the history index');
assert.ok(historyCalls.some(call => call[0] === 'lineTo' && call[1] === 3 && call[2] === 4));
assert.equal(historyCalls.some(call => call[0] === 'destination-out'), false);
assert.deepEqual(history[0].points, [{ x: 1, y: 2 }, { x: 3, y: 4 }], 'redraw does not mutate stored history');

assert.doesNotThrow(() => redrawCanvas({ width: 1000, height: 750, getContext: () => null }, history, 1));
console.log('PASS: consistent mobile/desktop coordinates, bounds, history replay, tap dots, eraser reset');
