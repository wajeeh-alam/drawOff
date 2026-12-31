// A made-up round for trying the studio and for tests: a sun against a house.

const ring = (cx, cy, r, from = 0, to = Math.PI * 2, steps = 40) =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const a = from + (to - from) * (i / steps);
    return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
  });
const line = (x1, y1, x2, y2, steps = 12) =>
  Array.from({ length: steps + 1 }, (_, i) => ({ x: x1 + (x2 - x1) * (i / steps), y: y1 + (y2 - y1) * (i / steps) }));
const brush = (colour, width, points) => ({ type: 'brush', colour, width, points });

export function sampleCapture(id = 'sample-round') {
  const left = [
    brush('#f5b400', 14, ring(500, 360, 150)),
    ...Array.from({ length: 10 }, (_, i) => {
      const a = (i / 10) * Math.PI * 2;
      return brush('#f08c00', 10, line(500 + Math.cos(a) * 185, 360 + Math.sin(a) * 185, 500 + Math.cos(a) * 270, 360 + Math.sin(a) * 270));
    }),
    brush('#222222', 12, ring(450, 330, 14)),
    brush('#222222', 12, ring(550, 330, 14)),
    brush('#222222', 10, ring(500, 400, 60, 0.2 * Math.PI, 0.8 * Math.PI)),
  ];
  const right = [
    brush('#5a3e2b', 12, [...line(300, 650, 300, 400), ...line(300, 400, 700, 400), ...line(700, 400, 700, 650), ...line(700, 650, 300, 650)]),
    brush('#c0392b', 12, [...line(270, 410, 500, 220), ...line(500, 220, 730, 410)]),
    brush('#2d6cdf', 30, ring(440, 520, 30)),
    brush('#2d6cdf', 10, ring(420, 500, 20)),
    brush('#5a3e2b', 12, [...line(560, 650, 560, 520), ...line(560, 520, 640, 520), ...line(640, 520, 640, 650)]),
    brush('#27ae60', 22, line(0, 690, 1000, 690, 30)),
  ];
  const events = [];
  left.forEach((stroke, i) => events.push({ t: 2500 + i * 3500, side: 'left', op: 'draw', stroke }));
  right.forEach((stroke, i) => events.push({ t: 4000 + i * 6500, side: 'right', op: 'draw', stroke }));
  // The house's window gets undone and redrawn smaller.
  events.push({ t: 25_500, side: 'right', op: 'undo' });
  events.push({ t: 42_000, side: 'right', op: 'draw', stroke: brush('#2d6cdf', 10, ring(440, 520, 32)) });
  events.sort((a, b) => a.t - b.t);
  return {
    version: 1,
    id,
    createdAt: Date.now(),
    visibility: 'public',
    roundNumber: 1,
    prompt: 'A sunny day',
    drawingMs: 60_000,
    votingMs: 15_000,
    votingStartsAt: 60_000,
    left: { name: 'sketchwizard' },
    right: { name: 'Bob' },
    events,
    votes: [
      { t: 62_000, voter: 1, vote: 'right' },
      { t: 64_500, voter: 2, vote: 'left' },
      { t: 66_000, voter: 3, vote: 'left' },
      { t: 70_000, voter: 1, vote: 'left' },
    ],
    result: {
      winner: 'left',
      leftVotes: 3,
      rightVotes: 0,
      leftScore: 88,
      rightScore: 41,
      leftReasoning: 'A cheerful, instantly readable sun with rays and a smile. The prompt asked for a sunny day and this delivers it.',
      rightReasoning: 'A tidy house and grass, but the sun is missing entirely, so it barely reads as a sunny day.',
    },
  };
}
