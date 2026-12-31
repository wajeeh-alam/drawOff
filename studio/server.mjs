// drawOff Reel Studio: a local review tool. Run with `npm start` in studio/.
//
// It pulls finished rounds from the game server, ranks them for review,
// renders each one as a vertical video, and mixes in background music.
// Nothing is posted anywhere; approved reels are copied to studio/out/.

import './lib/env.mjs';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { basename, extname, join } from 'node:path';
import { renderCover, renderVideo } from './lib/render.mjs';
import { geminiConfigured, rank } from './lib/rank.mjs';
import { listTracks, mixMusic, pickTrack } from './lib/music.mjs';
import { fetchRounds, syncSource } from './lib/sync.mjs';
import { sampleCapture } from './lib/sample.mjs';
import {
  MUSIC, OUT, PLATFORMS, ROOT, ensureDirs, loadState, newReel, readRound, reelDir, reviewOrder, saveState, writeRound,
} from './lib/store.mjs';

const PORT = Number(process.env.STUDIO_PORT || 5180);
const GAME_URL = process.env.GAME_URL_TEXT || 'drawoff.up.railway.app';
const AUTO_SYNC_MINUTES = Number(process.env.AUTO_SYNC_MINUTES ?? 15);

await ensureDirs();
const state = await loadState();
// Jobs interrupted by a restart start over.
for (const reel of Object.values(state.reels)) {
  if (reel.status === 'rendering') reel.status = 'queued';
}
const lastSync = { at: null, added: 0, error: null, running: false };

// ---------------------------------------------------------------------------
// Worker: one job at a time. Your own requests (re-render, music) go first,
// then new rounds get a cover and a ranking, then the best-ranked unrendered
// reel is rendered.
// ---------------------------------------------------------------------------

const requested = [];
let current = null;

function request(type, id) {
  if (!requested.some((job) => job.type === type && job.id === id)) requested.push({ type, id });
  pump();
}

function nextJob() {
  if (requested.length) return requested.shift();
  const reels = Object.values(state.reels);
  const pending = reels.find((reel) => reel.status === 'pending');
  if (pending) return { type: 'prepare', id: pending.id };
  const queued = reels.filter((reel) => reel.status === 'queued').sort(reviewOrder)[0];
  return queued ? { type: 'render', id: queued.id } : null;
}

async function pump() {
  if (current) return;
  const job = nextJob();
  if (!job) return;
  current = { ...job, progress: 0 };
  const reel = state.reels[job.id];
  try {
    if (reel) await run(job, reel);
  } catch (error) {
    if (reel) {
      reel.status = 'failed';
      reel.error = error instanceof Error ? error.message.slice(0, 600) : String(error);
    }
    console.error(`[studio] ${job.type} ${job.id} failed:`, error);
  }
  current = null;
  await saveState(state);
  setImmediate(pump);
}

async function run(job, reel) {
  const capture = await readRound(reel.id);
  const dir = reelDir(reel.id);
  await mkdir(dir, { recursive: true });
  const options = { showNames: reel.render.showNames, hook: reel.render.hook, url: GAME_URL };

  if (job.type === 'prepare') {
    const cover = await renderCover(capture, options, join(dir, 'cover.png'));
    reel.rank = await rank(capture, cover);
    reel.status = 'queued';
    reel.error = null;
    return;
  }

  if (job.type === 'rank') {
    const cover = await renderCover(capture, options, join(dir, 'cover.png'));
    reel.rank = await rank(capture, cover);
    return;
  }

  if (job.type === 'render') {
    const previous = reel.status;
    reel.status = 'rendering';
    await saveState(state);
    await renderCover(capture, options, join(dir, 'cover.png'));
    reel.render.duration = await renderVideo(capture, options, join(dir, 'silent.mp4'), (progress) => {
      if (current) current.progress = progress;
    });
    reel.render.renderedAt = Date.now();
    await mix(reel);
    reel.status = ['approved', 'rejected'].includes(previous) ? previous : 'ready';
    reel.error = null;
    if (reel.status === 'approved') await exportReel(reel);
    return;
  }

  if (job.type === 'mix') {
    await mix(reel);
    if (reel.status === 'approved') await exportReel(reel);
  }
}

/** Mixes the chosen track, or the least-used one if you haven't chosen. */
async function mix(reel) {
  const tracks = await listTracks(MUSIC);
  if (!reel.music.chosen || (reel.music.track && !tracks.includes(reel.music.track))) {
    reel.music.track = pickTrack(tracks, state.musicUsage);
  }
  const dir = reelDir(reel.id);
  await mixMusic({
    video: join(dir, 'silent.mp4'),
    musicDir: MUSIC,
    track: reel.music.track,
    offset: reel.music.offset,
    volume: reel.music.volume,
    duration: reel.render.duration,
    out: join(dir, 'final.mp4'),
  });
  if (reel.music.track && reel.music.usageCounted !== reel.music.track) {
    state.musicUsage[reel.music.track] = (state.musicUsage[reel.music.track] ?? 0) + 1;
    reel.music.usageCounted = reel.music.track;
  }
  reel.music.mixedAt = Date.now();
}

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'reel';
}

async function exportReel(reel) {
  const date = new Date(reel.createdAt).toISOString().slice(0, 10);
  const name = `${date}-${slug(reel.prompt)}-${reel.id.slice(0, 8)}.mp4`;
  if (reel.exported && reel.exported !== name) await rm(join(OUT, reel.exported), { force: true });
  await copyFile(join(reelDir(reel.id), 'final.mp4'), join(OUT, name));
  reel.exported = name;
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

async function addCapture(capture) {
  if (state.reels[capture.id]) return false;
  await writeRound(capture);
  state.reels[capture.id] = newReel(capture);
  return true;
}

async function sync() {
  if (lastSync.running) return lastSync;
  lastSync.running = true;
  try {
    const rounds = await fetchRounds(state.syncedUntil);
    let added = 0;
    for (const capture of rounds) {
      if (await addCapture(capture)) added += 1;
      state.syncedUntil = Math.max(state.syncedUntil, capture.createdAt);
    }
    Object.assign(lastSync, { at: Date.now(), added, error: null });
    await saveState(state);
    pump();
  } catch (error) {
    Object.assign(lastSync, { at: Date.now(), added: 0, error: error instanceof Error ? error.message : String(error) });
  } finally {
    lastSync.running = false;
  }
  return lastSync;
}

if (syncSource().configured) {
  void sync();
  if (AUTO_SYNC_MINUTES > 0) setInterval(() => void sync(), AUTO_SYNC_MINUTES * 60_000).unref();
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.woff2': 'font/woff2',
};

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Serves a file with Range support, which video and audio seeking need. */
async function sendFile(req, res, path, { download } = {}) {
  let info;
  try {
    info = await stat(path);
  } catch {
    return json(res, 404, { error: 'not found' });
  }
  const headers = {
    'content-type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  };
  if (download) headers['content-disposition'] = `attachment; filename="${download}"`;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
    if (start > end || start >= info.size) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${info.size}`, 'content-length': end - start + 1 });
    return createReadStream(path, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'content-length': info.size });
  createReadStream(path).pipe(res);
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 65_536) throw new Error('body too large');
  }
  return body ? JSON.parse(body) : {};
}

function publicReel(reel) {
  const base = `/media/${reel.id}`;
  const stamp = reel.music.mixedAt ?? reel.render.renderedAt ?? 0;
  return {
    ...reel,
    cover: reel.rank ? `${base}/cover.png?v=${reel.render.renderedAt ?? 0}` : null,
    silent: reel.render.renderedAt ? `${base}/silent.mp4?v=${reel.render.renderedAt}` : null,
    final: reel.music.mixedAt ? `${base}/final.mp4?v=${stamp}` : null,
  };
}

async function snapshot() {
  const reels = Object.values(state.reels).sort(reviewOrder).map(publicReel);
  return {
    reels,
    tracks: await listTracks(MUSIC),
    worker: current ? { ...current, prompt: state.reels[current.id]?.prompt ?? '' } : null,
    waiting: requested.length + Object.values(state.reels).filter((reel) => ['pending', 'queued'].includes(reel.status)).length,
    sync: { ...lastSync, ...syncSource() },
    gemini: geminiConfigured(),
    paths: { music: MUSIC, out: OUT },
  };
}

const routes = {
  'GET /api/state': async () => snapshot(),
  'POST /api/sync': async () => sync(),
  'POST /api/sample': async () => {
    const capture = sampleCapture(`sample-${Date.now().toString(36)}`);
    await addCapture(capture);
    await saveState(state);
    pump();
    return { id: capture.id };
  },
  'POST /api/music/fill': async () => {
    // Give every reel that went out without music the least-used track.
    if (!(await listTracks(MUSIC)).length) return { queued: 0 };
    const missing = Object.values(state.reels).filter((reel) => reel.music.mixedAt && !reel.music.track && !reel.music.chosen);
    for (const reel of missing) request('mix', reel.id);
    return { queued: missing.length };
  },
  'POST /api/reels/:id/render': async (reel, body) => {
    if (typeof body.showNames === 'boolean') reel.render.showNames = body.showNames;
    if (typeof body.hook === 'string') reel.render.hook = body.hook.slice(0, 80);
    request('render', reel.id);
    return { ok: true };
  },
  'POST /api/reels/:id/music': async (reel, body) => {
    const tracks = await listTracks(MUSIC);
    if (body.track !== null && !tracks.includes(body.track)) throw Object.assign(new Error('unknown track'), { status: 400 });
    reel.music.track = body.track;
    reel.music.chosen = true;
    reel.music.offset = Math.max(0, Number(body.offset) || 0);
    reel.music.volume = Math.min(1, Math.max(0, Number(body.volume ?? 0.9)));
    if (!reel.render.renderedAt) return { ok: true };
    request('mix', reel.id);
    return { ok: true };
  },
  'POST /api/reels/:id/rank': async (reel) => {
    request('rank', reel.id);
    return { ok: true };
  },
  'POST /api/reels/:id/status': async (reel, body) => {
    if (!['ready', 'approved', 'rejected'].includes(body.status)) throw Object.assign(new Error('bad status'), { status: 400 });
    if (!reel.render.renderedAt) throw Object.assign(new Error('not rendered yet'), { status: 409 });
    reel.status = body.status;
    if (body.status === 'approved') await exportReel(reel);
    else if (reel.exported) {
      await rm(join(OUT, reel.exported), { force: true });
      reel.exported = null;
    }
    return { ok: true };
  },
  'POST /api/reels/:id/posted': async (reel, body) => {
    if (!PLATFORMS.includes(body.platform)) throw Object.assign(new Error('bad platform'), { status: 400 });
    if (body.posted) reel.posted[body.platform] = Date.now();
    else delete reel.posted[body.platform];
    return { ok: true };
  },
  'POST /api/reels/:id/reveal': async (reel) => {
    const target = reel.exported ? join(OUT, reel.exported) : join(reelDir(reel.id), 'final.mp4');
    spawn('open', ['-R', target], { stdio: 'ignore' }).on('error', () => {});
    return { ok: true };
  },
};

const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

const server = createServer(async (req, res) => {
  try {
    // Only this machine's browser may use the studio: refuse other Host
    // names (DNS rebinding) and cross-site POSTs (they cannot set x-studio).
    if (!LOCAL_HOSTS.has(req.headers.host ?? '')) return json(res, 403, { error: 'forbidden' });
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    if (req.method === 'POST' && req.headers['x-studio'] !== '1') return json(res, 403, { error: 'forbidden' });

    const media = /^\/media\/([\w-]+)\/(cover\.png|silent\.mp4|final\.mp4)$/.exec(url.pathname);
    if (req.method === 'GET' && media) {
      const reel = state.reels[media[1]];
      if (!reel) return json(res, 404, { error: 'not found' });
      const download = url.searchParams.has('download') ? (reel.exported ?? `${slug(reel.prompt)}.mp4`) : undefined;
      return sendFile(req, res, join(reelDir(reel.id), media[2]), { download });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/music/')) {
      const name = basename(decodeURIComponent(url.pathname.slice('/music/'.length)));
      if (!(await listTracks(MUSIC)).includes(name)) return json(res, 404, { error: 'not found' });
      return sendFile(req, res, join(MUSIC, name));
    }
    if (req.method === 'GET' && url.pathname.startsWith('/fonts/')) {
      return sendFile(req, res, join(ROOT, '..', 'public', 'fonts', basename(url.pathname)));
    }

    const reelRoute = /^\/api\/reels\/([\w-]+)\/(\w+)$/.exec(url.pathname);
    const key = reelRoute ? `${req.method} /api/reels/:id/${reelRoute[2]}` : `${req.method} ${url.pathname}`;
    const handler = routes[key];
    if (handler) {
      const body = req.method === 'POST' ? await readBody(req) : {};
      if (reelRoute) {
        const reel = state.reels[reelRoute[1]];
        if (!reel) return json(res, 404, { error: 'not found' });
        const result = await handler(reel, body);
        await saveState(state);
        pump();
        return json(res, 200, result);
      }
      return json(res, 200, await handler(body));
    }

    if (req.method === 'GET') {
      const file = url.pathname === '/' ? 'index.html' : basename(url.pathname);
      return sendFile(req, res, join(ROOT, 'public', file));
    }
    json(res, 404, { error: 'not found' });
  } catch (error) {
    json(res, error?.status ?? 500, { error: error instanceof Error ? error.message : 'error' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  const source = syncSource();
  console.log(`Reel Studio: http://localhost:${PORT}`);
  console.log(`  rounds from ${source.url}${source.configured ? '' : ' (set REELS_TOKEN in studio/.env to sync)'}`);
  console.log(`  ranking: ${geminiConfigured() ? 'Gemini' : 'heuristic (no GEMINI_API_KEY)'}`);
  console.log(`  music folder: ${MUSIC}`);
  pump();
});
