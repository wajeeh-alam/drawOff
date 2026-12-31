// The studio's state: one JSON file plus a folder per round.
//
// data/rounds/<id>.json     captured round from the game server
// data/reels/<id>/          cover.png, silent.mp4, final.mp4
// data/state.json           review status, ranking, music, and posting per reel
// out/                      approved reels, named for upload

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const DATA = join(ROOT, 'data');
export const ROUNDS = join(DATA, 'rounds');
export const REELS = join(DATA, 'reels');
export const OUT = join(ROOT, 'out');
export const MUSIC = join(ROOT, 'music');
const STATE = join(DATA, 'state.json');

export const PLATFORMS = ['tiktok', 'youtube', 'instagram'];

export async function ensureDirs() {
  for (const dir of [ROUNDS, REELS, OUT, MUSIC]) await mkdir(dir, { recursive: true });
}

export async function loadState() {
  try {
    const state = JSON.parse(await readFile(STATE, 'utf8'));
    return { reels: {}, syncedUntil: 0, musicUsage: {}, ...state };
  } catch {
    return { reels: {}, syncedUntil: 0, musicUsage: {} };
  }
}

let writing = Promise.resolve();
/** Writes are serialised and atomic, so a crash never leaves half a file. */
export function saveState(state) {
  writing = writing.then(async () => {
    const tmp = `${STATE}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2));
    await rename(tmp, STATE);
  });
  return writing;
}

export function reelDir(id) {
  return join(REELS, id);
}

export async function readRound(id) {
  return JSON.parse(await readFile(join(ROUNDS, `${id}.json`), 'utf8'));
}

export async function writeRound(capture) {
  await writeFile(join(ROUNDS, `${capture.id}.json`), JSON.stringify(capture));
}

/** A new reel waiting for its cover, ranking, and render. */
export function newReel(capture) {
  return {
    id: capture.id,
    createdAt: capture.createdAt,
    prompt: capture.prompt,
    names: [capture.left.name, capture.right.name],
    status: 'pending',
    error: null,
    rank: null,
    render: { showNames: true, hook: '', duration: null, renderedAt: null },
    music: { track: null, offset: 0, volume: 0.9, mixedAt: null },
    posted: {},
    exported: null,
  };
}

/** Review order: Gemini's ranking first, newest first among equals. */
export function reviewOrder(a, b) {
  return (b.rank?.score ?? -1) - (a.rank?.score ?? -1) || b.createdAt - a.createdAt;
}
