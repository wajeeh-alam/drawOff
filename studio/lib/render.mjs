// Paints a captured round as a 1080×1920 vertical video and encodes it with
// ffmpeg. The output has no audio; music is mixed in afterwards (music.mjs),
// so changing the track never needs a re-render.

import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { CANVAS_HEIGHT, CANVAS_WIDTH, SideReplay, drawStroke, lastDrawTime, sideSteps, tallyAt } from './replay.mjs';

export const WIDTH = 1080;
export const HEIGHT = 1920;
export const FPS = 30;

const fontDir = fileURLToPath(new URL('../../public/fonts/', import.meta.url));
for (const font of ['gochi-hand-latin-400-normal', 'sofia-sans-latin-400-normal', 'sofia-sans-latin-600-normal', 'sofia-sans-extra-condensed-latin-800-normal']) {
  GlobalFonts.registerFromPath(`${fontDir}${font}.woff2`);
}
const DISPLAY = "800 {size}px 'Sofia Sans Extra Condensed'";
const BODY = "600 {size}px 'Sofia Sans'";
const HAND = "400 {size}px 'Gochi Hand'";
const font = (template, size) => template.replace('{size}', String(Math.round(size)));

const C = {
  bg: '#0f1226',
  bgTop: '#1b1840',
  glow: '#312b66',
  ink: '#eef2ff',
  muted: '#b8c1e0',
  border: '#4b5688',
  purple: '#6d5bd0',
  purpleLight: '#a99cf2',
  blue: '#536fd7',
  red: '#a3123f',
  panel: '#292657',
  paper: '#f7f7ff',
};

// Card layout. Sized to stay clear of the caption and button overlays that
// TikTok, Reels, and Shorts draw along the bottom and right edges.
const CARD_W = 720;
const CARD_H = CARD_W * CANVAS_HEIGHT / CANVAS_WIDTH;
const CARD_X = (WIDTH - CARD_W) / 2;
const TOP_Y = 460;
const BAR_Y = TOP_Y + CARD_H + 22;
const CARDS = { left: { x: CARD_X, y: TOP_Y }, right: { x: CARD_X, y: BAR_Y + 50 + 44 } };

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const easeOut = (value) => 1 - (1 - clamp(value)) ** 3;
const easeBack = (value) => {
  const v = clamp(value);
  return 1 + 2.4 * (v - 1) ** 3 + 1.4 * (v - 1) ** 2;
};

/** Scene start and end times in seconds. */
export function planTimeline(capture) {
  const drawSpanMs = clamp(lastDrawTime(capture) + 400, 1000, capture.drawingMs);
  const drawSeconds = clamp(drawSpanMs / 1000, 3, 10);
  const hasVotes = capture.votes.length > 0;
  const hasAi = capture.result.leftScore !== null || capture.result.rightScore !== null;
  const scenes = {};
  let at = 0;
  for (const [name, length] of [
    ['intro', 1.6],
    ['draw', drawSeconds],
    ['time', 0.8],
    ['vote', hasVotes ? 3 : 1.4],
    ['verdict', hasAi ? 5.2 : 2.6],
    ['outro', 2.2],
  ]) {
    scenes[name] = [at, at + length];
    at += length;
  }
  return { scenes, total: at, drawSpanMs, speed: drawSpanMs / 1000 / drawSeconds };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function wrap(ctx, text, maxWidth, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth || !line) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last.trimEnd()}…`;
  }
  return lines;
}

/** Largest font size (down to min) at which text fits in maxLines. */
function fitText(ctx, template, text, maxWidth, maxLines, size, min) {
  for (let s = size; s >= min; s -= 4) {
    ctx.font = font(template, s);
    const lines = wrap(ctx, text, maxWidth, maxLines + 1);
    if (lines.length <= maxLines) return { size: s, lines };
  }
  ctx.font = font(template, min);
  return { size: min, lines: wrap(ctx, text, maxWidth, maxLines) };
}

function pill(ctx, text, x, y, { fill = C.panel, color = C.ink, size = 30, align = 'left', template = BODY, stroke = C.border } = {}) {
  ctx.font = font(template, size);
  const w = ctx.measureText(text).width + size * 1.1;
  const h = size * 1.6;
  const left = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
  roundRect(ctx, left, y - h / 2, w, h, h / 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.lineWidth = 3;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + w / 2, y + 2);
  return w;
}

export class ReelPainter {
  constructor(capture, options = {}) {
    this.capture = capture;
    this.options = {
      showNames: options.showNames !== false,
      hook: (options.hook ?? '').trim(),
      url: options.url ?? 'drawoff.up.railway.app',
    };
    this.plan = planTimeline(capture);
    this.canvas = createCanvas(WIDTH, HEIGHT);
    this.ctx = this.canvas.getContext('2d');
    this.sides = {};
    for (const side of ['left', 'right']) {
      const layer = createCanvas(CARD_W, CARD_H);
      const layerCtx = layer.getContext('2d');
      layerCtx.scale(CARD_W / CANVAS_WIDTH, CARD_H / CANVAS_HEIGHT);
      this.sides[side] = { replay: new SideReplay(sideSteps(capture, side)), layer, layerCtx, resets: 0, t: -1 };
    }
    const names = this.options.showNames
      ? [capture.left.name, capture.right.name]
      : ['Artist 1', 'Artist 2'];
    this.names = { left: names[0], right: names[1] };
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

  paint(sec) {
    const { ctx, plan } = this;
    const { scenes } = plan;
    const t = this.drawingTime(sec);
    for (const side of ['left', 'right']) this.updateLayer(side, t);

    // Background.
    const gradient = ctx.createLinearGradient(0, 0, 0, HEIGHT);
    gradient.addColorStop(0, C.bgTop);
    gradient.addColorStop(1, C.bg);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    const glow = ctx.createRadialGradient(WIDTH / 2, 0, 0, WIDTH / 2, 0, 900);
    glow.addColorStop(0, 'rgba(49, 43, 102, 0.9)');
    glow.addColorStop(1, 'rgba(49, 43, 102, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    this.paintHeader(sec, t);
    const winner = sec >= scenes.verdict[0] ? this.capture.result.winner : null;
    for (const side of ['left', 'right']) this.paintCard(side, sec, t, winner);
    this.paintMiddle(sec);
    if (sec >= scenes.verdict[0]) this.paintVerdict(sec);
    if (sec >= scenes.time[0] && sec < scenes.vote[0] + 0.3) this.paintStamp('TIME!', (sec - scenes.time[0]) / 0.35, sec >= scenes.vote[0] ? 1 - (sec - scenes.vote[0]) / 0.3 : 1);
    if (sec < scenes.intro[1]) this.paintIntro(sec);
    if (sec >= scenes.outro[0]) this.paintOutro(sec);
    return this.canvas;
  }

  paintHeader(sec, t) {
    const { ctx, capture, plan } = this;
    const { scenes } = plan;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    // Status row: wordmark in the middle, the clock or phase on the left,
    // and the playback speed on the right while drawing.
    const rowY = 240;
    ctx.font = font(DISPLAY, 58);
    const drawWidth = ctx.measureText('draw').width;
    const offWidth = ctx.measureText('Off').width;
    const left = WIDTH / 2 - (drawWidth + offWidth) / 2;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = C.ink;
    ctx.fillText('draw', left, rowY + 4);
    ctx.fillStyle = C.purpleLight;
    ctx.fillText('Off', left + drawWidth, rowY + 4);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    // One big line when it fits, otherwise two smaller ones above the cards.
    let fitted = fitText(ctx, DISPLAY, capture.prompt, CARD_W + 120, 1, 92, 66);
    ctx.font = font(DISPLAY, fitted.size);
    if (ctx.measureText(capture.prompt).width > CARD_W + 120) fitted = fitText(ctx, DISPLAY, capture.prompt, CARD_W + 120, 2, 64, 44);
    ctx.fillStyle = C.ink;
    const lastBaseline = TOP_Y - 48;
    fitted.lines.forEach((line, index) => {
      ctx.fillText(line, WIDTH / 2, lastBaseline - (fitted.lines.length - 1 - index) * fitted.size * 0.92);
    });

    let status;
    if (sec < scenes.time[0]) {
      const remaining = Math.max(0, Math.ceil((capture.drawingMs - t) / 1000));
      status = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
    } else if (sec < scenes.vote[0]) status = "TIME'S UP";
    else if (sec < scenes.verdict[0]) status = 'JUDGING';
    else status = 'RESULT';
    pill(ctx, status, CARD_X, rowY, { template: DISPLAY, size: 34, fill: C.panel });
    if (sec >= scenes.draw[0] && sec < scenes.time[0] && plan.speed >= 1.5) {
      pill(ctx, `${Math.round(plan.speed)}× SPEED`, CARD_X + CARD_W, rowY, { align: 'right', template: DISPLAY, size: 34, fill: C.red, stroke: null });
    }
  }

  paintCard(side, sec, t, winner) {
    const { ctx } = this;
    const { x, y } = CARDS[side];
    const state = this.sides[side];
    const isWinner = winner === side || winner === 'tie';
    const highlight = winner && winner === side ? easeOut((sec - this.plan.scenes.verdict[0]) / 0.4) : 0;

    ctx.save();
    if (highlight > 0) {
      ctx.shadowColor = C.purpleLight;
      ctx.shadowBlur = 50 * highlight;
    }
    roundRect(ctx, x, y, CARD_W, CARD_H, 26);
    ctx.fillStyle = C.paper;
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRect(ctx, x, y, CARD_W, CARD_H, 26);
    ctx.clip();
    ctx.drawImage(state.layer, x, y);
    const partial = state.replay.inProgress(t);
    if (partial && partial.type !== 'eraser') {
      ctx.translate(x, y);
      ctx.scale(CARD_W / CANVAS_WIDTH, CARD_H / CANVAS_HEIGHT);
      drawStroke(ctx, partial);
    }
    ctx.restore();

    roundRect(ctx, x, y, CARD_W, CARD_H, 26);
    ctx.lineWidth = 6 + 4 * highlight;
    ctx.strokeStyle = highlight > 0 ? C.purpleLight : C.border;
    ctx.stroke();

    const label = this.names[side];
    pill(ctx, label.length > 24 ? `${label.slice(0, 23)}…` : label, x + 22, y, { size: 32 });
    if (winner && isWinner) {
      const pop = easeBack((sec - this.plan.scenes.verdict[0] - 0.2) / 0.45);
      if (pop > 0) {
        ctx.save();
        ctx.translate(x + CARD_W - 22, y);
        ctx.scale(pop, pop);
        pill(ctx, winner === 'tie' ? 'TIE' : 'WINNER', 0, 0, { align: 'right', template: DISPLAY, size: 40, fill: C.red, stroke: '#f3a6b8' });
        ctx.restore();
      }
    }
  }

  /** "VS" while drawing, then the judges' live vote bar. */
  paintMiddle(sec) {
    const { ctx, capture, plan } = this;
    const { scenes } = plan;
    const cy = BAR_Y + 25;
    if (sec < scenes.vote[0]) {
      ctx.beginPath();
      ctx.arc(WIDTH / 2, cy, 40, 0, Math.PI * 2);
      ctx.fillStyle = C.red;
      ctx.fill();
      ctx.lineWidth = 5;
      ctx.strokeStyle = C.bg;
      ctx.stroke();
      ctx.fillStyle = C.ink;
      ctx.font = font(DISPLAY, 40);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('VS', WIDTH / 2, cy + 2);
      return;
    }
    const progress = clamp((sec - scenes.vote[0]) / (scenes.vote[1] - scenes.vote[0] - 0.3));
    const votingAt = capture.votingStartsAt + progress * capture.votingMs;
    const live = sec >= scenes.verdict[0]
      ? { left: capture.result.leftVotes, right: capture.result.rightVotes }
      : tallyAt(capture, votingAt);
    const total = live.left + live.right;
    const share = total ? live.left / total : 0.5;

    roundRect(ctx, CARD_X, BAR_Y, CARD_W, 50, 25);
    ctx.fillStyle = C.panel;
    ctx.fill();
    if (total) {
      ctx.save();
      roundRect(ctx, CARD_X, BAR_Y, CARD_W, 50, 25);
      ctx.clip();
      ctx.fillStyle = C.blue;
      ctx.fillRect(CARD_X, BAR_Y, CARD_W * share, 50);
      ctx.fillStyle = C.purple;
      ctx.fillRect(CARD_X + CARD_W * share, BAR_Y, CARD_W * (1 - share), 50);
      ctx.restore();
    }
    ctx.textBaseline = 'middle';
    ctx.fillStyle = C.ink;
    ctx.font = font(DISPLAY, 34);
    if (!capture.votes.length) {
      ctx.textAlign = 'center';
      ctx.fillText('NO JUDGE VOTES · THE AI DECIDES', WIDTH / 2, cy + 2);
      return;
    }
    ctx.textAlign = 'left';
    ctx.fillText(`▲ ${live.left}`, CARD_X + 24, cy + 2);
    ctx.textAlign = 'right';
    ctx.fillText(`${live.right} ▼`, CARD_X + CARD_W - 24, cy + 2);
    ctx.textAlign = 'center';
    ctx.fillText('JUDGES VOTE', WIDTH / 2, cy + 2);
  }

  /** AI score badges and the judge's comment typed over each drawing. */
  paintVerdict(sec) {
    const { ctx, capture, plan } = this;
    const since = sec - plan.scenes.verdict[0];
    for (const side of ['left', 'right']) {
      const { x, y } = CARDS[side];
      const score = capture.result[`${side}Score`];
      const reasoning = capture.result[`${side}Reasoning`];
      const delay = side === 'left' ? 0.4 : 0.7;
      if (score !== null) {
        const pop = easeBack((since - delay) / 0.5);
        if (pop > 0) {
          ctx.save();
          ctx.translate(x + CARD_W - 90, y + 100);
          ctx.scale(pop, pop);
          ctx.beginPath();
          ctx.arc(0, 0, 64, 0, Math.PI * 2);
          ctx.fillStyle = C.bg;
          ctx.fill();
          ctx.lineWidth = 6;
          ctx.strokeStyle = C.purpleLight;
          ctx.stroke();
          ctx.fillStyle = C.ink;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = font(DISPLAY, 58);
          ctx.fillText(String(score), 0, -6);
          ctx.fillStyle = C.purpleLight;
          ctx.font = font(BODY, 20);
          ctx.fillText('AI SCORE', 0, 34);
          ctx.restore();
        }
      }
      if (reasoning) {
        const typed = clamp((since - delay - 0.4) / 2.2);
        if (typed <= 0) continue;
        ctx.font = font(BODY, 30);
        const lines = wrap(ctx, reasoning, CARD_W - 64, 5);
        const totalChars = lines.join(' ').length;
        let remaining = Math.ceil(totalChars * typed);
        const boxH = lines.length * 38 + 40;
        ctx.save();
        roundRect(ctx, x, y, CARD_W, CARD_H, 26);
        ctx.clip();
        const fade = ctx.createLinearGradient(0, y + CARD_H - boxH - 50, 0, y + CARD_H);
        fade.addColorStop(0, 'rgba(15, 18, 38, 0)');
        fade.addColorStop(0.3, 'rgba(15, 18, 38, 0.82)');
        fade.addColorStop(1, 'rgba(15, 18, 38, 0.94)');
        ctx.fillStyle = fade;
        ctx.fillRect(x, y + CARD_H - boxH - 50, CARD_W, boxH + 50);
        ctx.restore();
        ctx.fillStyle = C.ink;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        lines.forEach((line, index) => {
          if (remaining <= 0) return;
          ctx.fillText(line.slice(0, remaining), x + 32, y + CARD_H - boxH + 28 + index * 38);
          remaining -= line.length + 1;
        });
      }
    }
  }

  paintStamp(text, appear, opacity) {
    const { ctx } = this;
    const scale = 1.6 - 0.6 * easeOut(appear);
    ctx.save();
    ctx.globalAlpha = clamp(opacity) * clamp(appear * 2);
    ctx.translate(WIDTH / 2, BAR_Y + 25);
    ctx.rotate(-0.08);
    ctx.scale(scale, scale);
    pill(ctx, text, 0, 0, { align: 'center', template: DISPLAY, size: 96, fill: C.red, stroke: C.ink });
    ctx.restore();
  }

  paintIntro(sec) {
    const { ctx, capture, options, plan } = this;
    const end = plan.scenes.intro[1];
    const fade = 1 - clamp((sec - (end - 0.4)) / 0.4);
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.fillStyle = 'rgba(15, 18, 38, 0.9)';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    let y = 760;
    if (options.hook) {
      ctx.fillStyle = C.purpleLight;
      const fitted = fitText(ctx, HAND, options.hook, 900, 2, 76, 48);
      fitted.lines.forEach((line, index) => ctx.fillText(line, WIDTH / 2, y + index * fitted.size * 1.05));
      y += fitted.lines.length * fitted.size * 1.05 + 40;
    }
    ctx.fillStyle = C.muted;
    ctx.font = font(BODY, 40);
    ctx.fillText('2 artists · 1 prompt · 60 seconds', WIDTH / 2, y);
    // Starts mostly visible, so the first frame (often the thumbnail) shows the prompt.
    const pop = 0.75 + 0.25 * easeBack(sec / 0.4);
    ctx.translate(WIDTH / 2, y + 60);
    ctx.scale(pop, pop);
    const fitted = fitText(ctx, DISPLAY, capture.prompt.toUpperCase(), 940, 3, 150, 80);
    ctx.fillStyle = C.ink;
    fitted.lines.forEach((line, index) => ctx.fillText(line, 0, fitted.size * 0.92 * (index + 1)));
    ctx.restore();
  }

  paintOutro(sec) {
    const { ctx, options, plan } = this;
    const appear = easeOut((sec - plan.scenes.outro[0]) / 0.35);
    ctx.save();
    ctx.globalAlpha = appear;
    ctx.fillStyle = 'rgba(15, 18, 38, 0.9)';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = C.ink;
    ctx.font = font(DISPLAY, 128);
    ctx.fillText('COULD YOU', WIDTH / 2, 820);
    ctx.fillStyle = C.purpleLight;
    ctx.fillText('BEAT THEM?', WIDTH / 2, 940);
    ctx.fillStyle = C.muted;
    ctx.font = font(BODY, 42);
    ctx.fillText('Play free in your browser', WIDTH / 2, 1030);
    pill(ctx, options.url, WIDTH / 2, 1130, { align: 'center', size: 46, fill: C.blue, stroke: '#7187df' });
    ctx.restore();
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
  const png = await painter.paint(painter.plan.scenes.time[0] - 0.01).encode('png');
  await writeFile(outPath, png);
  return png;
}
