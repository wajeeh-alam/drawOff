// Orders the review queue. Gemini looks at both finished drawings and the
// result and guesses how watchable the clip is. It only decides the order you
// review reels in; it never approves, rejects, or edits anything.
//
// Without GEMINI_API_KEY, or when a call fails, a simple heuristic is used.

import { GoogleGenAI, Type } from '@google/genai';
import { countStrokes } from './replay.mjs';

const MODEL = process.env.RANK_MODEL || process.env.SCORING_MODEL || 'gemini-3.5-flash-lite';
const TIMEOUT_MS = 30_000;

const SYSTEM = [
  'You help choose which rounds of drawOff, a two-player drawing game, would make the best',
  'short vertical videos (TikTok, Instagram Reels, YouTube Shorts). In each round two artists',
  'draw the same prompt in 60 seconds, judges vote, and an AI judge scores both drawings.',
  'You see both finished drawings (top artist, bottom artist) and the result.',
  '',
  'Score 0-100 for how likely a viewer is to watch to the end and share it. Reward funny or',
  'surprising drawings, impressive skill, a big gap in quality, a close or controversial result,',
  'and a witty judge comment. Penalise near-empty canvases and dull scribbles.',
  'Set "flag" to true if either drawing or name looks sexual, hateful, or otherwise unsafe to',
  'post, and explain it in the reason. A human reviews every clip; you only set the order.',
  '',
  'Also suggest an on-screen hook of at most 6 words that makes people want to know who won,',
  'without giving it away, and a post caption of at most 150',
  'characters that ends with 3 to 5 relevant hashtags.',
].join('\n');

let client;
function gemini() {
  if (client !== undefined) return client;
  try {
    client = process.env.GEMINI_API_KEY ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null;
  } catch {
    client = null;
  }
  return client;
}

export function geminiConfigured() {
  return Boolean(gemini());
}

function describe(capture) {
  const r = capture.result;
  const score = (value) => (value === null ? 'unavailable' : `${value}/100`);
  return [
    `Prompt: "${capture.prompt}"`,
    `Top artist: ${capture.left.name}, ${countStrokes(capture, 'left')} strokes, AI score ${score(r.leftScore)}.`,
    `Top AI comment: ${r.leftReasoning ?? 'none'}`,
    `Bottom artist: ${capture.right.name}, ${countStrokes(capture, 'right')} strokes, AI score ${score(r.rightScore)}.`,
    `Bottom AI comment: ${r.rightReasoning ?? 'none'}`,
    `Judge votes: top ${r.leftVotes}, bottom ${r.rightVotes}. Winner: ${r.winner === 'left' ? 'top' : r.winner === 'right' ? 'bottom' : 'tie'}.`,
  ].join('\n');
}

/** Used when Gemini is unavailable. Rewards effort on both sides, drama, and judge comments. */
export function heuristicRank(capture) {
  const r = capture.result;
  const left = countStrokes(capture, 'left');
  const right = countStrokes(capture, 'right');
  let score = 20 * Math.min(1, (left + right) / 40);
  if (left >= 3 && right >= 3) score += 25;
  else if (left + right >= 3) score += 8;
  const votes = r.leftVotes + r.rightVotes;
  if (votes) score += 15 * (1 - Math.abs(r.leftVotes - r.rightVotes) / votes) + Math.min(10, votes * 2);
  if (r.leftScore !== null && r.rightScore !== null) {
    const gap = Math.abs(r.leftScore - r.rightScore);
    score += gap >= 40 || gap <= 8 ? 10 : 4;
  }
  if (r.leftReasoning || r.rightReasoning) score += 12;
  if (capture.events.some((event) => event.op === 'undo')) score += 3;
  return {
    score: Math.round(Math.min(100, score)),
    source: 'heuristic',
    reason: 'Ranked by effort, vote drama, and judge comments (Gemini unavailable).',
    hook: '',
    caption: `Two strangers, 60 seconds, one prompt: "${capture.prompt}". Who won? #drawing #drawoff #art #challenge`,
    flag: false,
  };
}

export async function rank(capture, coverPng) {
  const ai = gemini();
  if (!ai) return heuristicRank(capture);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: [{
        role: 'user',
        parts: [
          { inlineData: { mimeType: 'image/png', data: Buffer.from(coverPng).toString('base64') } },
          { text: describe(capture) },
        ],
      }],
      config: {
        abortSignal: controller.signal,
        systemInstruction: SYSTEM,
        maxOutputTokens: 1024,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            score: { type: Type.INTEGER },
            reason: { type: Type.STRING },
            hook: { type: Type.STRING },
            caption: { type: Type.STRING },
            flag: { type: Type.BOOLEAN },
          },
          required: ['score', 'reason', 'hook', 'caption', 'flag'],
        },
      },
    });
    const parsed = JSON.parse(response.text ?? '');
    return {
      score: Math.max(0, Math.min(100, Math.round(Number(parsed.score) || 0))),
      source: 'gemini',
      reason: String(parsed.reason ?? '').slice(0, 300),
      hook: String(parsed.hook ?? '').slice(0, 80),
      caption: String(parsed.caption ?? '').slice(0, 300),
      flag: parsed.flag === true,
    };
  } catch (error) {
    return { ...heuristicRank(capture), reason: `Gemini failed (${error instanceof Error ? error.message.slice(0, 120) : 'unknown error'}); ranked by heuristic.` };
  } finally {
    clearTimeout(timer);
  }
}
