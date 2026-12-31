// Replays a captured round, one canvas side at a time.
//
// The server logs a stroke when the artist lifts the pen, so only its end time
// is known. Each stroke is animated over an estimated drawing time that ends at
// its timestamp and never starts before the previous event on that side.

export const CANVAS_WIDTH = 1000;
export const CANVAS_HEIGHT = 750;

const MS_PER_POINT = 16;
const MIN_STROKE_MS = 120;
const MAX_STROKE_MS = 2500;

/** Events for one side with an animation start time for each stroke. */
export function sideSteps(capture, side) {
  let previous = 0;
  return capture.events
    .filter((event) => event.side === side)
    .map((event) => {
      const start = event.op === 'draw'
        ? Math.max(previous, event.t - Math.min(MAX_STROKE_MS, Math.max(MIN_STROKE_MS, event.stroke.points.length * MS_PER_POINT)))
        : event.t;
      previous = event.t;
      return { ...event, start };
    });
}

/**
 * Mirrors the server's history rules: drawing after an undo drops the
 * undone strokes, and undo/redo move an index through the history.
 */
export class SideReplay {
  constructor(steps) {
    this.steps = steps;
    this.applied = 0;
    this.history = [];
    this.index = -1;
    /** Bumped when strokes disappear, so a cached drawing must be rebuilt. */
    this.resets = 0;
    /** Strokes appended since the last reset, in order. */
    this.appended = [];
  }

  /** Applies every event up to time t (ms since the round started). */
  advance(t) {
    while (this.applied < this.steps.length && this.steps[this.applied].t <= t) {
      const step = this.steps[this.applied++];
      if (step.op === 'draw') {
        // Undone strokes past the index are already hidden, so the new
        // stroke always lands on top of what is visible.
        this.history = this.history.slice(0, this.index + 1);
        this.history.push(step.stroke);
        this.index = this.history.length - 1;
        this.appended.push(step.stroke);
      } else if (step.op === 'undo' && this.index >= 0) {
        this.index -= 1;
        this.resets += 1;
      } else if (step.op === 'redo' && this.index + 1 < this.history.length) {
        this.index += 1;
        this.appended.push(this.history[this.index]);
      }
    }
  }

  visible() {
    return this.history.slice(0, this.index + 1);
  }

  /** The stroke being drawn at time t, cut to its progress so far. */
  inProgress(t) {
    const step = this.steps[this.applied];
    if (!step || step.op !== 'draw' || t < step.start || t >= step.t) return null;
    const fraction = (t - step.start) / Math.max(1, step.t - step.start);
    const count = Math.max(1, Math.ceil(step.stroke.points.length * fraction));
    return { ...step.stroke, points: step.stroke.points.slice(0, count) };
  }
}

/** When the last stroke landed, so idle time at the end can be skipped. */
export function lastDrawTime(capture) {
  return capture.events.reduce((latest, event) => Math.max(latest, event.t), 0);
}

/** Running human tally at time t during voting. Later votes replace earlier ones. */
export function tallyAt(capture, t) {
  const current = new Map();
  for (const vote of capture.votes) {
    if (vote.t > t) break;
    current.set(vote.voter, vote.vote);
  }
  let left = 0;
  let right = 0;
  for (const vote of current.values()) {
    if (vote === 'left') left += 1;
    else right += 1;
  }
  return { left, right };
}

export function countStrokes(capture, side) {
  const replay = new SideReplay(sideSteps(capture, side));
  replay.advance(Infinity);
  return replay.visible().length;
}

export function drawStroke(ctx, stroke) {
  const first = stroke.points[0];
  if (!first) return;
  ctx.globalCompositeOperation = stroke.type === 'eraser' ? 'destination-out' : 'source-over';
  ctx.strokeStyle = ctx.fillStyle = stroke.colour;
  ctx.lineWidth = stroke.width;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  if (stroke.points.length === 1) {
    ctx.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.moveTo(first.x, first.y);
    for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
}
