// Paints a captured round as a 1080×1920 vertical video and encodes it with
// ffmpeg. The output has no audio; music is mixed in afterwards (music.mjs),
// so changing the track never needs a re-render.
//
// The picture is the site's own split, turned on its side: one artist above,
// one below. The seam between them is the score. It leans as people vote, and
// the winner's half takes the whole screen.

import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, Path2D } from '@napi-rs/canvas';
import { CANVAS_HEIGHT, CANVAS_WIDTH, SideReplay, drawStroke, lastDrawTime, sideSteps, tallyAt } from './replay.mjs';
import { shortComment, tellStory } from './story.mjs';

export const WIDTH = 1080;
export const HEIGHT = 1920;
export const FPS = 30;

GlobalFonts.registerFromPath(fileURLToPath(new URL('../../public/fonts/schibsted-grotesk-latin-wght-normal.woff2', import.meta.url)), 'Schibsted Grotesk');

const C = { raspberry: '#b5164a', lavender: '#c9c1ff', paper: '#f7f7ff', ink: '#1b1840', ear: '#4338ca', gold: '#ffc93c' };
const SIDES = ['left', 'right'];
/** The ground each side stands on, and the text colour that reads on it. */
const GROUND = { left: { fill: C.raspberry, text: '#ffffff' }, right: { fill: C.lavender, text: C.ink } };
const CROWN = new Path2D('M34 158L16 48L92 104L150 18L208 104L284 48L266 158Z');

// Everything that matters stays inside 130–1600 px: TikTok, Reels and Shorts
// put their own text and buttons below and above that.
const SEAM = 962;
const SLANT = 26;
/** Where each drawing stands in each scene: centre, width, and lean in radians. */
const LAYOUT = {
  hook: { left: [520, 714, 742, -0.045], right: [560, 1306, 742, 0.04] },
  draw: { left: [540, 690, 690, 0], right: [540, 1318, 690, 0] },
  ai: { left: [368, 596, 592, 0], right: [660, 1262, 592, 0] },
};
LAYOUT.vote = LAYOUT.ai;

/** Seconds into the vote when the last one has landed. */
const COUNTED = 1.5;

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const mix = (a, b, t) => a + (b - a) * t;
const easeOut = (value) => 1 - (1 - clamp(value)) ** 4;
const easeInOut = (value) => { const v = clamp(value); return v < 0.5 ? 4 * v ** 3 : 1 - (-2 * v + 2) ** 3 / 2; };
const easeBack = (value) => { const v = clamp(value); return 1 + 2.7 * (v - 1) ** 3 + 1.7 * (v - 1) ** 2; };

/** Scene start and end times in seconds. */
export function planTimeline(capture) {
  const drawSpanMs = clamp(lastDrawTime(capture) + 400, 1000, capture.drawingMs);
  const drawSeconds = clamp(drawSpanMs / 1000, 3, 8);
  const story = tellStory(capture, { left: '', right: '' });
  const scenes = {};
  let at = 0;
  for (const [name, length] of [
    ['hook', 1.5],
    ['rewind', 0.5],
    ['draw', drawSeconds],
    ['hold', 0.5],
    ['ai', story.ai ? 4 : 0],
    ['vote', story.people ? 2.9 : 0],
    ['win', 2.8],
    ['outro', 2],
  ]) {
    scenes[name] = [at, at + length];
    at += length;
  }
  return { scenes, total: at, drawSpanMs, speed: drawSpanMs / 1000 / drawSeconds };
}

function setFont(ctx, size, weight = 800) {
  ctx.font = `${weight} ${Math.round(size)}px 'Schibsted Grotesk'`;
  ctx.letterSpacing = `${(-0.04 * size).toFixed(1)}px`;
}

function wrap(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (!line || ctx.measureText(next).width <= maxWidth) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** The largest size at which the text fits, with its lines evened out so no word is left alone. */
function fitText(ctx, text, { width, lines: maxLines, size, min, weight }) {
  for (let s = size; ; s -= 3) {
    setFont(ctx, s, weight);
    let lines = wrap(ctx, text, width);
    const fits = lines.length <= maxLines && lines.every((line) => ctx.measureText(line).width <= width);
    if (!fits && s > min) continue;
    for (let narrow = width; fits && lines.length > 1 && narrow > width / 2; narrow -= 20) {
      const even = wrap(ctx, text, narrow);
      if (even.length > lines.length || even.some((line) => ctx.measureText(line).width > narrow)) break;
      lines = even;
    }
    if (lines.length > maxLines) {
      lines.length = maxLines;
      lines[maxLines - 1] += '…';
    }
    return { size: s, lines };
  }
}

const newLayer = () => createCanvas(CANVAS_WIDTH, CANVAS_HEIGHT);

export class ReelPainter {
  constructor(capture, options = {}) {
    this.capture = capture;
    this.names = options.showNames === false
      ? { left: 'Artist 1', right: 'Artist 2' }
      : { left: capture.left.name, right: capture.right.name };
    this.story = tellStory(capture, this.names);
    this.hook = (options.hook ?? '').trim() || this.story.hook;
    this.url = options.url ?? 'drawoff.up.railway.app';
    this.comments = { left: shortComment(capture.result.leftReasoning), right: shortComment(capture.result.rightReasoning) };
    this.plan = planTimeline(capture);
    this.canvas = createCanvas(WIDTH, HEIGHT);
    this.ctx = this.canvas.getContext('2d');
    this.sides = {};
    for (const side of SIDES) {
      const steps = sideSteps(capture, side);
      const layer = newLayer();
      const finished = this.paintUpTo(steps, Infinity);
      this.sides[side] = { steps, finished, replay: new SideReplay(steps), layer, layerCtx: layer.getContext('2d'), resets: 0, t: -1 };
    }
  }

  paintUpTo(steps, t) {
    const layer = newLayer();
    const replay = new SideReplay(steps);
    replay.advance(t);
    for (const stroke of replay.visible()) drawStroke(layer.getContext('2d'), stroke);
    return layer;
  }

  /** Round time (ms) shown at reel time `sec`. Only moves forwards. */
  drawingTime(sec) {
    const [start, end] = this.plan.scenes.draw;
    return clamp((sec - start) / (end - start)) * this.plan.drawSpanMs;
  }

  updateLayer(side, t) {
    const state = this.sides[side];
    if (t < state.t) throw new Error('frames must be painted in order');
    state.t = t;
    const { replay, layerCtx } = state;
    replay.advance(t);
    if (replay.resets !== state.resets) {
      state.resets = replay.resets;
      layerCtx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      for (const stroke of replay.visible()) drawStroke(layerCtx, stroke);
    } else {
      for (const stroke of replay.appended) drawStroke(layerCtx, stroke);
    }
    replay.appended = [];
  }

  /** How far into a scene `sec` is: seconds since it began, and the share of it that is over. */
  into(scene, sec) {
    const [start, end] = this.plan.scenes[scene];
    return { on: sec >= start && sec < end, since: sec - start, part: end > start ? clamp((sec - start) / (end - start)) : sec >= start ? 1 : 0 };
  }

  sceneAt(sec) {
    return Object.keys(this.plan.scenes).find((name) => this.into(name, sec).on) ?? 'outro';
  }

  paint(sec) {
    const { ctx, plan } = this;
    const t = this.drawingTime(sec);
    for (const side of SIDES) this.updateLayer(side, t);
    const scene = this.sceneAt(sec);
    this.seam = this.seamAt(sec);
    this.lean = SLANT;

    ctx.save();
    // The opening lands with a thump that dies away within half a second.
    if (scene === 'hook') {
      const kick = 16 * Math.exp(-sec * 9);
      ctx.translate(Math.sin(sec * 95) * kick, Math.cos(sec * 80) * kick);
    }
    this.paintGround();
    if (scene === 'outro') this.paintOutro(sec);
    else {
      for (const side of this.capture.result.winner === 'left' ? ['right', 'left'] : SIDES) this.paintCard(side, sec, t);
      if (!['hook', 'win'].includes(scene)) this.paintLogo(540, 96, 46);
      this.paintHeadline(sec, scene);
      if (['draw', 'hold'].includes(scene)) this.paintNames(sec, t);
      if (['ai', 'vote'].includes(scene)) this.paintNumbers(sec);
      if (scene === 'ai') this.paintComments(sec);
      if (scene === 'win') this.paintWinner(sec);
    }
    ctx.restore();
    return this.canvas;
  }

  // -- the split ------------------------------------------------------------

  /** Height of the seam in the middle of the screen. */
  seamAt(sec) {
    const { capture, plan } = this;
    const { winner } = capture.result;
    if (sec >= plan.scenes.outro[0]) {
      const from = winner === 'left' ? HEIGHT + 60 : winner === 'right' ? -60 : SEAM;
      return mix(from, SEAM, easeOut((sec - plan.scenes.outro[0]) / 0.45));
    }
    let seam = SEAM;
    if (sec >= plan.scenes.vote[0]) {
      const { left, right } = this.tally(sec);
      const pull = left + right ? (left - right) / (left + right) : 0;
      this.pull = mix(this.pull ?? 0, pull, 0.16);
      seam += this.pull * 76;
    }
    const win = this.into('win', sec);
    if (win.since >= 0 && winner !== 'tie') seam = mix(seam, winner === 'left' ? HEIGHT + 60 : -60, easeInOut(win.since / 0.55));
    return seam;
  }

  halfPath(side) {
    const { ctx, seam, lean } = this;
    const edge = side === 'left' ? -60 : HEIGHT + 60;
    ctx.beginPath();
    ctx.moveTo(-60, edge);
    ctx.lineTo(WIDTH + 60, edge);
    ctx.lineTo(WIDTH + 60, seam + lean);
    ctx.lineTo(-60, seam - lean);
    ctx.closePath();
  }

  paintGround() {
    const { ctx, seam, lean } = this;
    for (const side of SIDES) {
      this.halfPath(side);
      ctx.fillStyle = GROUND[side].fill;
      ctx.fill();
    }
    ctx.beginPath();
    ctx.moveTo(-60, seam - lean);
    ctx.lineTo(WIDTH + 60, seam + lean);
    ctx.lineWidth = 10;
    ctx.strokeStyle = C.paper;
    ctx.stroke();
  }

  /** Runs `paint` once per half, clipped, so text always has the colour that reads on its ground. */
  onBoth(paint) {
    const { ctx } = this;
    for (const side of SIDES) {
      ctx.save();
      this.halfPath(side);
      ctx.clip();
      ctx.fillStyle = ctx.strokeStyle = GROUND[side].text;
      paint();
      ctx.restore();
    }
  }

  // -- the drawings ---------------------------------------------------------

  place(side, sec) {
    const { scenes } = this.plan;
    const moves = [['hook', 0, 0], ['draw', scenes.rewind[0], 0.5]];
    // Without an AI verdict, the vote is what moves them aside.
    if (this.story.ai || this.story.people) moves.push(['ai', scenes.ai[0], 0.45]);
    if (this.capture.result.winner === 'tie') moves.push(['draw', scenes.win[0], 0.45]);
    let spot = LAYOUT.hook[side];
    for (const [name, start, length] of moves) if (length && sec > start) spot = spot.map((value, i) => mix(value, LAYOUT[name][side][i], easeInOut((sec - start) / length)));
    const win = this.into('win', sec);
    const { winner } = this.capture.result;
    if (win.since >= 0 && winner !== 'tie') {
      const go = easeInOut(win.since / 0.55);
      const end = side === winner ? [540, 1010, 940, side === 'left' ? -0.025 : 0.025] : [540, side === 'left' ? -500 : HEIGHT + 500, 500, 0.3];
      spot = spot.map((value, i) => mix(value, end[i], go));
    }
    return spot;
  }

  paintCard(side, sec, t) {
    const { ctx, plan } = this;
    const state = this.sides[side];
    let [x, y, w, lean] = this.place(side, sec);
    let picture = state.layer;
    if (sec < plan.scenes.hook[1]) {
      // Both halves are already colliding on the first frame.
      const land = easeBack(sec / 0.32);
      x += (side === 'left' ? -1 : 1) * 120 * (1 - land);
      lean *= 1 + 0.5 * (1 - land);
      w *= 1 + 0.02 * this.into('hook', sec).part;
      picture = state.finished;
    } else if (sec < plan.scenes.rewind[1]) {
      picture = this.paintUpTo(state.steps, plan.drawSpanMs * (1 - easeInOut(this.into('rewind', sec).part)));
    }
    const h = w * CANVAS_HEIGHT / CANVAS_WIDTH;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(lean);
    ctx.save();
    ctx.shadowColor = 'rgba(27, 24, 64, 0.34)';
    ctx.shadowBlur = 44;
    ctx.shadowOffsetY = 16;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.restore();
    ctx.beginPath();
    ctx.rect(-w / 2, -h / 2, w, h);
    ctx.clip();
    ctx.drawImage(picture, -w / 2, -h / 2, w, h);
    const partial = sec >= plan.scenes.draw[0] ? state.replay.inProgress(t) : null;
    if (partial && partial.type !== 'eraser') {
      ctx.translate(-w / 2, -h / 2);
      ctx.scale(w / CANVAS_WIDTH, h / CANVAS_HEIGHT);
      drawStroke(ctx, partial);
    }
    ctx.restore();
  }

  // -- the words ------------------------------------------------------------

  paintHeadline(sec, scene) {
    const { capture, story, plan } = this;
    const since = sec - plan.scenes[scene][0];
    if (scene === 'hook' || scene === 'rewind') {
      const opening = scene === 'hook';
      const fitted = this.write(this.hook, { y: 236, size: 140, min: 80, lines: 2, width: 1000, pop: opening ? 1.06 - 0.06 * easeOut(since / 0.25) : 1, alpha: opening ? 1 : 1 - since / 0.25 });
      if (opening) this.underline(fitted, 236, (since - 0.3) / 0.3);
    } else if (scene === 'draw' || scene === 'hold') {
      this.write(capture.prompt, { y: 262, size: 96, min: 48, lines: 2, width: 1000, alpha: scene === 'draw' ? since / 0.2 : 1 });
    } else if (scene === 'ai') this.write(story.ai, { y: 268, size: 104, min: 50, lines: 1, width: 1000, slide: since });
    else if (scene === 'vote') {
      // The question first, the answer once the last vote is in.
      const answer = since - COUNTED;
      this.write(answer < 0 ? 'People vote…' : story.people, { y: 268, size: 104, min: 50, lines: 1, width: 1000, slide: answer < 0 ? since : answer });
    }
  }

  /** A pen stroke under the last words of the hook. */
  underline({ size, lines }, y, progress) {
    const { ctx } = this;
    if (progress <= 0) return;
    setFont(ctx, size);
    const line = lines.at(-1);
    const whole = ctx.measureText(line).width;
    const last = ctx.measureText(line.split(' ').at(-1)).width;
    const from = WIDTH / 2 + whole / 2 - last - 6;
    const base = y + ((lines.length - 1) / 2) * size * 0.96 + size * 0.34 + 26;
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= 40 * easeOut(progress); i += 1) {
      const t = i / 20;
      // There and back again, like someone really means it.
      ctx.lineTo(from + (t <= 1 ? t : 2 - t) * (last + 10), base + (t <= 1 ? -5 * t : -5 + 20 * (t - 1)) + Math.sin(i * 0.5) * 2.5);
    }
    ctx.lineWidth = 11;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = C.gold;
    ctx.stroke();
    ctx.restore();
  }

  /** One centred block of text around `y`. */
  write(text, { y, size, min, lines, weight = 800, width = 960, x = WIDTH / 2, pop = 1, alpha = 1, slide }) {
    const { ctx } = this;
    const fitted = fitText(ctx, text, { width, lines, size, min, weight });
    const step = fitted.size * 0.96;
    const rise = slide === undefined ? 0 : 46 * (1 - easeOut(slide / 0.35));
    this.onBoth(() => {
      ctx.globalAlpha = clamp(slide === undefined ? alpha : slide / 0.15);
      setFont(ctx, fitted.size, weight);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.translate(x, y + rise);
      ctx.scale(pop, pop);
      fitted.lines.forEach((line, i) => ctx.fillText(line, 0, (i - (fitted.lines.length - 1) / 2) * step + fitted.size * 0.34));
    });
    return fitted;
  }

  paintNames(sec, t) {
    const { ctx, capture, names } = this;
    const [x, y, w] = LAYOUT.draw.left;
    const left = x - w / 2;
    const remaining = Math.max(0, Math.ceil((capture.drawingMs - t) / 1000));
    ctx.textBaseline = 'alphabetic';
    const label = (text, px, py, align, colour) => {
      setFont(ctx, 46, 700);
      ctx.textAlign = align;
      ctx.fillStyle = colour;
      ctx.fillText(text, px, py);
    };
    const top = y - w * 0.375 - 18;
    label(this.cut(names.left, w - 150), left, top, 'left', GROUND.left.text);
    label(`0:${String(Math.min(59, remaining)).padStart(2, '0')}`, left + w, top, 'right', GROUND.left.text);
    label(this.cut(names.right, w), left, LAYOUT.draw.right[1] - w * 0.375 - 18, 'left', GROUND.right.text);
  }

  cut(text, width) {
    const { ctx } = this;
    setFont(ctx, 46, 700);
    let out = text;
    while (out.length > 2 && ctx.measureText(out === text ? out : `${out}…`).width > width) out = out.slice(0, -1);
    return out === text ? out : `${out.trimEnd()}…`;
  }

  tally(sec) {
    const { capture, plan } = this;
    if (sec >= plan.scenes.win[0]) return { left: capture.result.leftVotes, right: capture.result.rightVotes };
    const progress = clamp(this.into('vote', sec).since / COUNTED);
    return progress >= 1
      ? { left: capture.result.leftVotes, right: capture.result.rightVotes }
      : tallyAt(capture, capture.votingStartsAt + progress * capture.votingMs);
  }

  /** The AI's score beside each drawing, which then turns into people's votes. */
  paintNumbers(sec) {
    const { ctx, capture, story } = this;
    const voting = this.into('vote', sec).on;
    const since = voting ? this.into('vote', sec).since : this.into('ai', sec).since;
    const tally = this.tally(sec);
    for (const side of SIDES) {
      const [cx, cy, w] = this.place(side, sec);
      const x = side === 'left' ? (cx + w / 2 + WIDTH - 40) / 2 : (cx - w / 2 + 40) / 2;
      const score = capture.result[`${side}Score`] ?? 0;
      const count = easeOut((since - 0.25) / 0.8);
      const value = voting ? tally[side] : Math.round(score * count);
      const unit = voting ? (value === 1 ? 'vote' : 'votes') : 'AI score';
      ctx.save();
      ctx.globalAlpha = clamp((since - (voting ? 0 : 0.2)) / 0.15);
      ctx.fillStyle = GROUND[side].text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      const name = fitText(ctx, this.names[side], { width: 230, lines: 1, size: 48, min: 30, weight: 700 });
      setFont(ctx, name.size, 700);
      ctx.fillText(this.cutTo(this.names[side], 230), x, cy - 92);
      // A new vote makes its number jump.
      if (voting && this.seen && this.seen[side] !== value) this.jump = { ...this.jump, [side]: sec };
      const bump = 1 + 0.16 * Math.exp(-(sec - (this.jump?.[side] ?? -9)) * 8);
      ctx.translate(x, cy + 76);
      ctx.scale(voting ? bump : 1, voting ? bump : 1);
      setFont(ctx, value >= 100 ? 158 : 190, 900);
      ctx.fillText(String(value), 0, 0);
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = clamp((since - (voting ? 0 : 0.2)) / 0.15);
      ctx.fillStyle = GROUND[side].text;
      ctx.textAlign = 'center';
      setFont(ctx, 38, 600);
      ctx.fillText(unit, x, cy + 138);
      ctx.restore();
    }
    if (voting) this.seen = { ...tally };
    // The judge rings its favourite by hand.
    const favourite = story.ai && (capture.result.leftScore === capture.result.rightScore ? null : capture.result.leftScore > capture.result.rightScore ? 'left' : 'right');
    if (!voting && favourite) {
      const [cx, cy, w] = this.place(favourite, sec);
      this.ring(favourite === 'left' ? (cx + w / 2 + WIDTH - 40) / 2 : (cx - w / 2 + 40) / 2, cy + 10, 170, 168, (since - 1.05) / 0.4, favourite === 'left' ? C.gold : C.raspberry);
    }
  }

  cutTo(text, width) {
    const { ctx } = this;
    let out = text;
    while (out.length > 2 && ctx.measureText(out).width > width) out = `${out.replace(/…$/, '').slice(0, -1)}…`;
    return out;
  }

  ring(x, y, rx, ry, progress, colour) {
    const { ctx } = this;
    const end = easeInOut(progress) * (Math.PI * 2 + 0.5);
    if (end <= 0) return;
    ctx.save();
    ctx.beginPath();
    for (let a = 0; a <= end; a += 0.06) {
      const grow = 1 + a * 0.012;
      ctx.lineTo(x + Math.cos(a - 2.2) * rx * grow, y + Math.sin(a - 2.2) * ry * grow + Math.sin(a * 2) * 4);
    }
    ctx.lineWidth = 11;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = colour;
    ctx.stroke();
    ctx.restore();
  }

  /** Under each drawing, never on it. */
  paintComments(sec) {
    const { ctx } = this;
    const { since } = this.into('ai', sec);
    for (const side of SIDES) {
      const text = this.comments[side];
      if (!text) continue;
      const appear = (since - (side === 'left' ? 0.5 : 0.8)) / 0.3;
      if (appear <= 0) continue;
      const [, cy, w] = this.place(side, sec);
      setFont(ctx, 50, 700);
      const oneLine = ctx.measureText(text).width <= 980;
      const two = fitText(ctx, text, { width: oneLine ? 980 : 860, lines: oneLine ? 1 : 2, size: 50, min: 38, weight: 700 });
      ctx.save();
      ctx.globalAlpha = clamp(appear);
      ctx.fillStyle = GROUND[side].text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      setFont(ctx, two.size, 700);
      const top = cy + w * 0.375 + 60 + 18 * (1 - easeOut(appear));
      two.lines.forEach((line, i) => ctx.fillText(line, 540, top + i * two.size * 1.08));
      ctx.restore();
    }
  }

  paintWinner(sec) {
    const { ctx, capture, story } = this;
    const { winner } = capture.result;
    const { since } = this.into('win', sec);
    if (winner === 'tie') { this.write(story.end[0], { y: 268, size: 120, min: 64, lines: 1, slide: since }); return; }
    const two = story.end.length > 1;
    if (two) this.write(story.end[0], { y: 236, size: 92, min: 60, lines: 1, slide: since - 0.15, weight: 700 });
    this.write(story.end.at(-1), { y: two ? 372 : 330, size: 156, min: 70, lines: 1, slide: since - (two ? 0.75 : 0.25) });
    const drop = clamp((since - 0.85) / 0.4);
    if (drop <= 0) return;
    // The crown hangs on the corner of the paper, clear of the drawing.
    const [x, y, w] = this.place(winner, sec);
    ctx.save();
    ctx.translate(x + w / 2 - 40, mix(y - w * 0.375 - 300, y - w * 0.375 - 26, easeBack(drop)));
    ctx.rotate(0.2);
    ctx.scale(0.72, 0.72);
    ctx.translate(-150, -100);
    ctx.lineJoin = 'round';
    ctx.fillStyle = C.gold;
    ctx.fill(CROWN);
    ctx.lineWidth = 15;
    ctx.strokeStyle = C.ink;
    ctx.stroke(CROWN);
    ctx.restore();
  }

  // -- the logo and the ending ----------------------------------------------

  /** The site's sticker: a small split of its own, with Pip's crooked ears on the O. */
  paintLogo(x, y, size, wiggle = 0) {
    const { ctx } = this;
    setFont(ctx, size);
    ctx.save();
    const pad = size * 0.4;
    const draw = ctx.measureText('draw').width + pad * 1.9;
    const off = ctx.measureText('Off').width + pad * 1.9;
    const h = size * 1.5;
    const cut = size * 0.28;
    ctx.translate(x, y);
    ctx.rotate(-0.052);
    ctx.translate(-(draw + off - cut) / 2, -h / 2);
    const halves = new Path2D();
    halves.rect(0, 0, draw + off - cut, h);
    const ears = [new Path2D('M9 23C3 15 2 3 6 2.5C11 2 12 14 12.5 22'), new Path2D('M17 22C17 12 19 3 23 3.5C27 4 24 9 28 11')];
    const ear = (width, colour) => ears.forEach((path, i) => {
      ctx.save();
      ctx.translate(draw - cut + size * 0.3, -size * 0.42);
      ctx.scale(size / 25, size / 25);
      ctx.translate(i ? 17 : 11, 23);
      ctx.rotate((i ? 1 : -1) * wiggle);
      ctx.translate(i ? -17 : -11, -23);
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.lineWidth = width;
      ctx.strokeStyle = colour;
      ctx.stroke(path);
      ctx.restore();
    });
    // The paper rim keeps both halves visible on every ground.
    ear(9, C.paper);
    ctx.lineJoin = 'miter';
    ctx.lineWidth = size * 0.2;
    ctx.strokeStyle = C.paper;
    ctx.stroke(halves);
    ctx.fillStyle = C.lavender;
    ctx.fillRect(draw - cut, 0, off, h);
    ear(3.8, C.ear);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(draw, 0);
    ctx.lineTo(draw - cut, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = C.raspberry;
    ctx.fill();
    setFont(ctx, size);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('draw', pad * 0.9, h / 2 + size * 0.34);
    ctx.fillStyle = C.ink;
    ctx.fillText('Off', draw - cut + pad * 1.15, h / 2 + size * 0.34);
    ctx.restore();
  }

  paintOutro(sec) {
    const { ctx } = this;
    const { since } = this.into('outro', sec);
    this.write('Your turn.', { y: 560, size: 196, min: 120, lines: 1, slide: since - 0.15 });
    this.write('Draw it better in 60 seconds.', { y: 712, size: 56, min: 40, lines: 1, weight: 600, slide: since - 0.35 });
    const pop = easeBack((since - 0.3) / 0.4);
    if (pop <= 0) return;
    ctx.save();
    ctx.translate(540, 1210);
    ctx.scale(pop, pop);
    this.paintLogo(0, 0, 150, 0.16 * Math.sin(since * 12) * Math.exp(-Math.max(0, since - 0.6) * 1.6));
    ctx.restore();
    this.write(this.url, { y: 1426, size: 62, min: 36, lines: 1, weight: 700, slide: since - 0.55 });
  }
}

function run(command, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: [input ? 'pipe' : 'ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}: ${stderr}`))));
    if (input) input(child.stdin).catch((error) => {
      child.kill('SIGKILL');
      reject(error);
    });
  });
}

/** Renders the silent video. Returns its duration in seconds. */
export async function renderVideo(capture, options, outPath, onProgress = () => {}) {
  const painter = new ReelPainter(capture, options);
  const frames = Math.round(painter.plan.total * FPS);
  await run('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${WIDTH}x${HEIGHT}`, '-r', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-an', outPath,
  ], {
    input: async (stdin) => {
      for (let frame = 0; frame < frames; frame += 1) {
        const pixels = painter.paint(frame / FPS).data();
        if (!stdin.write(pixels)) await new Promise((resolve) => stdin.once('drain', resolve));
        if (frame % FPS === 0) onProgress(frame / frames);
      }
      stdin.end();
    },
  });
  onProgress(1);
  return frames / FPS;
}

/** A still of both finished drawings: the thumbnail and the image Gemini ranks. */
export async function renderCover(capture, options, outPath) {
  const painter = new ReelPainter(capture, options);
  const png = await painter.paint(painter.plan.scenes.hold[0] + 0.01).encode('png');
  await writeFile(outPath, png);
  return png;
}
