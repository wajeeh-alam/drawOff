// Background music: tracks live in studio/music/. Mixing copies the silent
// video stream, so swapping a track takes a second or two.

import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const AUDIO_FILE = /\.(mp3|m4a|aac|wav|ogg|flac)$/i;

export async function listTracks(dir) {
  const files = await readdir(dir).catch(() => []);
  return files.filter((file) => AUDIO_FILE.test(file) && !file.startsWith('.')).sort((a, b) => a.localeCompare(b));
}

/** The track used least so far, so reels don't all share one song. */
export function pickTrack(tracks, usage) {
  if (!tracks.length) return null;
  return [...tracks].sort((a, b) => (usage[a] ?? 0) - (usage[b] ?? 0) || a.localeCompare(b))[0];
}

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${stderr}`))));
  });
}

/**
 * Writes the final video. Without a track it gets a silent audio stream, so
 * TikTok and Instagram can still add a sound in their apps.
 */
export async function mixMusic({ video, musicDir, track, offset = 0, volume = 0.9, duration, out }) {
  if (!track) {
    await ffmpeg([
      '-i', video, '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
      '-t', duration.toFixed(3), '-movflags', '+faststart', out,
    ]);
    return;
  }
  const fadeOut = Math.max(0, duration - 1.5);
  await ffmpeg([
    '-i', video,
    '-stream_loop', '-1', '-ss', String(Math.max(0, offset)), '-i', join(musicDir, track),
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
    '-af', `volume=${Math.min(1, Math.max(0, volume)).toFixed(2)},afade=t=in:st=0:d=0.3,afade=t=out:st=${fadeOut.toFixed(2)}:d=1.5`,
    '-c:a', 'aac', '-b:a', '192k', '-t', duration.toFixed(3), '-movflags', '+faststart', out,
  ]);
}
