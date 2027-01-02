// Studio checks: replay rules, a full render, and music mixing.
// Needs ffmpeg and ffprobe on PATH.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SideReplay, sideSteps, tallyAt } from './lib/replay.mjs';
import { ReelPainter, renderCover, renderVideo } from './lib/render.mjs';
import { listTracks, mixMusic, pickTrack } from './lib/music.mjs';
import { shortComment, tellStory } from './lib/story.mjs';
import { heuristicRank } from './lib/rank.mjs';
import { sampleCapture } from './lib/sample.mjs';

const dot = (x) => ({ type: 'brush', colour: '#000', width: 4, points: [{ x, y: x }] });

// Replay follows the server's history rules.
{
  const capture = {
    events: [
      { t: 100, side: 'left', op: 'draw', stroke: dot(1) },
      { t: 200, side: 'left', op: 'draw', stroke: dot(2) },
      { t: 300, side: 'left', op: 'undo' },
      { t: 400, side: 'left', op: 'redo' },
      { t: 500, side: 'left', op: 'undo' },
      { t: 600, side: 'left', op: 'draw', stroke: dot(3) },
      { t: 700, side: 'right', op: 'draw', stroke: dot(9) },
    ],
  };
  const replay = new SideReplay(sideSteps(capture, 'left'));
  replay.advance(250);
  assert.deepEqual(replay.visible().map((s) => s.points[0].x), [1, 2]);
  replay.advance(350);
  assert.deepEqual(replay.visible().map((s) => s.points[0].x), [1]);
  assert.equal(replay.resets, 1);
  replay.advance(450);
  assert.deepEqual(replay.visible().map((s) => s.points[0].x), [1, 2]);
  replay.advance(Infinity);
  assert.deepEqual(replay.visible().map((s) => s.points[0].x), [1, 3], 'drawing after an undo drops the undone stroke');
  assert.equal(new SideReplay(sideSteps(capture, 'right')).steps.length, 1);

  const steps = sideSteps(capture, 'left');
  assert.ok(steps[1].start >= steps[0].t, 'a stroke never starts before the previous event on its side');
}

// Live tallies: a judge's later vote replaces the earlier one.
{
  const capture = { votes: [{ t: 1, voter: 1, vote: 'right' }, { t: 2, voter: 2, vote: 'left' }, { t: 3, voter: 1, vote: 'left' }] };
  assert.deepEqual(tallyAt(capture, 1.5), { left: 0, right: 1 });
  assert.deepEqual(tallyAt(capture, 3), { left: 2, right: 0 });
}

// Music picking and the heuristic ranking.
{
  assert.equal(pickTrack([], {}), null);
  assert.equal(pickTrack(['b.mp3', 'a.mp3'], { 'a.mp3': 2 }), 'b.mp3');
  const rank = heuristicRank(sampleCapture());
  assert.ok(rank.score > 50 && rank.score <= 100, `sample round ranks well (${rank.score})`);
}

// The words follow from the result.
{
  const names = { left: 'Nova', right: 'Pip' };
  const tell = (result) => tellStory({ result: { leftScore: 81, rightScore: 73, leftVotes: 1, rightVotes: 2, winner: 'right', ...result } }, names);
  assert.deepEqual(tell({}), { hook: 'The AI got this one wrong.', ai: 'The AI picks Nova.', people: 'People pick Pip.', end: ['AI overruled.', 'Pip wins!'] });
  assert.deepEqual(tell({ leftVotes: 2, rightVotes: 1, winner: 'left' }).end, ['Nova wins!']);
  assert.deepEqual(tell({ leftVotes: 1, rightVotes: 1, winner: 'left' }).end, ['The AI decides.', 'Nova wins!']);
  assert.equal(tell({ leftVotes: 0, rightVotes: 0, winner: 'left', rightScore: 13 }).hook, 'One of these got 13 out of 100.');
  assert.equal(tell({ leftVotes: 0, rightVotes: 0, winner: 'left' }).people, null);
  assert.equal(tell({ leftScore: null, rightScore: null }).ai, null);
  assert.equal(shortComment('Neat sails. The prompt asked for a boat and this delivers.'), 'Neat sails.');
  assert.equal(shortComment(null), '');
}

// Painting must go forwards in time.
{
  const painter = new ReelPainter(sampleCapture());
  painter.paint(5);
  assert.throws(() => painter.paint(1));
}

const dir = await mkdtemp(join(tmpdir(), 'reel-studio-'));
const probe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' }));
try {
  const capture = sampleCapture();
  const silent = join(dir, 'silent.mp4');
  const duration = await renderVideo(capture, { hook: 'Test hook' }, silent);
  const silentInfo = probe(silent);
  assert.deepEqual(silentInfo.streams.map((s) => s.codec_type), ['video']);
  assert.equal(silentInfo.streams[0].width, 1080);
  assert.equal(silentInfo.streams[0].height, 1920);
  assert.ok(Math.abs(Number(silentInfo.format.duration) - duration) < 0.1);

  const png = await renderCover(capture, {}, join(dir, 'cover.png'));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');

  // Without a track the final video still has a (silent) audio stream.
  const plain = join(dir, 'plain.mp4');
  await mixMusic({ video: silent, musicDir: dir, track: null, duration, out: plain });
  assert.deepEqual(probe(plain).streams.map((s) => s.codec_type).sort(), ['audio', 'video']);

  // A 5 second track loops to cover the whole reel.
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', join(dir, 'tone.mp3')]);
  await writeFile(join(dir, 'notes.txt'), 'not audio');
  assert.deepEqual(await listTracks(dir), ['tone.mp3']);
  const withMusic = join(dir, 'music.mp4');
  await mixMusic({ video: silent, musicDir: dir, track: 'tone.mp3', offset: 1, volume: 0.5, duration, out: withMusic });
  const info = probe(withMusic);
  assert.deepEqual(info.streams.map((s) => s.codec_type).sort(), ['audio', 'video']);
  assert.ok(Math.abs(Number(info.format.duration) - duration) < 0.2, `music is trimmed to the video (${info.format.duration})`);
  console.log(`PASS: studio replay, ${duration}s render, and music mixing`);
} finally {
  await rm(dir, { recursive: true, force: true });
}
