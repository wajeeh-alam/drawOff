/**
 * Ghost duels: one-player rounds against a recorded drawing.
 *
 * A finished drawing is stored with the timing of every stroke, so the next
 * player can draw against it as if its artist were there. Every pairing is a
 * duel that visitors can vote on. House duels (Nova against Pip) are stored
 * without strokes, because the browser draws those two itself.
 */

import { randomInt, randomUUID } from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { findWord, SOLO_ROUND_MS, SOLO_WORDS, wordOfTheDay, type Duel, type GhostDrawing, type TimedStroke } from '../src/solo/words.js';
import { db } from './db.js';
import { logSecurityEvent } from './logger.js';
import { hashPlayerKey } from './rating.js';
import { aiJudgeAvailable, scoreDrawing, validateImage } from './scoring.js';
import { sanitizeDisplayName, sanitizeStroke } from './security.js';

type Side = 'left' | 'right';
const HOUSE = { nova: 'Nova', pip: 'Pip' } as const;
const MAX_STROKES = 400;
const MAX_POINTS = 15_000;
/** Drawings disappear once this many different visitors report them. */
const REPORTS_TO_HIDE = 2;
/** How far back an opponent is picked from. */
const OPPONENT_POOL = 40;
/** A quick scribble is a poor welcome: ghosts need some ink, and an AI score if they have one. */
const GHOST_INK = 80;
const GHOST_SCORE = 30;
const KEEP_DUELS = 2_000;
const AI_DAILY_LIMIT = (() => { const raw = Number(process.env.SOLO_AI_DAILY_LIMIT); return Number.isInteger(raw) && raw >= 0 ? raw : 500; })();
const ID_RE = /^[a-z0-9-]{1,64}$/;

export async function initDuelsDb() {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS solo_drawings (
            id TEXT PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL, player_key TEXT,
            strokes TEXT NOT NULL, created_at INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0,
            ink INTEGER NOT NULL DEFAULT 0, score INTEGER
        )
    `);
    await db.execute(`CREATE INDEX IF NOT EXISTS solo_drawings_by_word ON solo_drawings (slug, hidden, created_at DESC)`);
    await db.execute(`
        CREATE TABLE IF NOT EXISTS solo_duels (
            id TEXT PRIMARY KEY, slug TEXT NOT NULL, left_id TEXT NOT NULL, right_id TEXT NOT NULL,
            left_votes INTEGER NOT NULL DEFAULT 0, right_votes INTEGER NOT NULL DEFAULT 0,
            ai TEXT, created_at INTEGER NOT NULL
        )
    `);
    await db.execute(`CREATE TABLE IF NOT EXISTS solo_votes (duel_id TEXT NOT NULL, voter TEXT NOT NULL, side TEXT NOT NULL, PRIMARY KEY (duel_id, voter))`);
    await db.execute(`CREATE TABLE IF NOT EXISTS solo_reports (drawing_id TEXT NOT NULL, reporter TEXT NOT NULL, PRIMARY KEY (drawing_id, reporter))`);
    await db.batch(SOLO_WORDS.map(({ slug }) => ({
        sql: `INSERT OR IGNORE INTO solo_duels (id, slug, left_id, right_id, created_at) VALUES (?, ?, 'nova', 'pip', 0)`,
        args: [`house-${slug}`, slug],
    })));
}

/** Rebuilds client strokes so nothing unexpected is stored, or returns null. */
function sanitizeTimedStrokes(value: unknown): TimedStroke[] | null {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_STROKES) return null;
    let points = 0;
    const strokes: TimedStroke[] = [];
    for (const item of value) {
        if (typeof item !== 'object' || item === null) return null;
        const raw = item as Record<string, unknown>;
        if (!Array.isArray(raw.points)) return null;
        points += raw.points.length;
        if (points > MAX_POINTS) return null;
        const stroke = sanitizeStroke({ ...raw, points: raw.points.map((point) => Array.isArray(point) ? { x: point[0], y: point[1] } : point) });
        const from = Number(raw.from), to = Number(raw.to);
        if (!stroke || !Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < from || to > SOLO_ROUND_MS + 2_000) return null;
        strokes.push({
            type: stroke.type, colour: stroke.colour, width: stroke.width, from: Math.round(from), to: Math.round(to),
            points: stroke.points.map((point) => [Math.round(point.x), Math.round(point.y)]),
        });
    }
    return strokes;
}

const isHouse = (id: string): id is keyof typeof HOUSE => id in HOUSE;

async function loadDrawing(id: string): Promise<GhostDrawing | null> {
    if (isHouse(id)) return { id, name: HOUSE[id], house: true, strokes: null };
    const { rows } = await db.execute({ sql: `SELECT name, strokes FROM solo_drawings WHERE id = ? AND hidden = 0`, args: [id] });
    const row = rows[0];
    return row ? { id, name: String(row.name), house: false, strokes: JSON.parse(String(row.strokes)) as TimedStroke[] } : null;
}

async function loadDuel(id: string, voter: string | null): Promise<Duel | null> {
    const { rows } = await db.execute({ sql: `SELECT * FROM solo_duels WHERE id = ?`, args: [id] });
    const row = rows[0];
    const entry = findWord(row?.slug);
    if (!row || !entry) return null;
    const [left, right] = await Promise.all([loadDrawing(String(row.left_id)), loadDrawing(String(row.right_id))]);
    if (!left || !right) return null;
    const vote = voter ? (await db.execute({ sql: `SELECT side FROM solo_votes WHERE duel_id = ? AND voter = ?`, args: [id, voter] })).rows[0]?.side : null;
    return {
        id, slug: entry.slug, word: entry.word, left, right,
        leftVotes: Number(row.left_votes), rightVotes: Number(row.right_votes),
        ai: row.ai ? JSON.parse(String(row.ai)) as Duel['ai'] : null,
        vote: vote === 'left' || vote === 'right' ? vote : null,
    };
}

const spent = { day: 0, calls: 0 };
/** Each verdict costs two model calls, so a day has a fixed budget. */
async function askAi(word: string, duelId: string, images: unknown): Promise<Duel['ai']> {
    if (!aiJudgeAvailable || typeof images !== 'object' || images === null) return null;
    const { left, right } = images as Record<string, unknown>;
    if (typeof left !== 'string' || typeof right !== 'string' || !validateImage(left).ok || !validateImage(right).ok) return null;
    const day = Math.floor(Date.now() / 86_400_000);
    if (spent.day !== day) Object.assign(spent, { day, calls: 0 });
    if (spent.calls >= AI_DAILY_LIMIT) return null;
    spent.calls += 1;
    const [a, b] = await Promise.all(([['left', left], ['right', right]] as const).map(([side, drawingBase64]) =>
        scoreDrawing({ promptText: word, drawingBase64, playerId: `solo:${duelId}:${side}`, roomId: `solo:${duelId}`, side })));
    // As in live rounds, a failed request says nothing about a drawing.
    if (!a || !b || a.error || b.error) return null;
    return { left: a.score, right: b.score, leftReason: a.reasoning, rightReason: b.reasoning };
}

/** "You" means the reader, so it can never be somebody's name. */
function signedName(value: unknown): string | null {
    const name = sanitizeDisplayName(value);
    return name && !/^you$/i.test(name) ? name : null;
}

const limited = (limit: number, minutes: number) => rateLimit({
    windowMs: minutes * 60_000, limit, standardHeaders: true, legacyHeaders: false,
    handler: (req, res) => {
        logSecurityEvent({ event: 'http_rate_limit', severity: 'warn', source: req.ip, details: { method: req.method, path: req.path } });
        res.status(429).json({ ok: false, error: 'Too many at once. Try again in a few minutes.' });
    },
});

export const duelsRouter = express.Router();
// A minute of drawing is larger than the site-wide body limit.
duelsRouter.use('/api/duels', express.json({ limit: '1mb' }));

/** Who to draw against: usually a recent stranger, otherwise a house artist. */
duelsRouter.get('/api/duels/opponent', async (req, res) => {
    const entry = findWord(req.query.word) ?? wordOfTheDay();
    const player = hashPlayerKey(req.get('x-player-key'));
    const wanted = typeof req.query.ghost === 'string' && ID_RE.test(req.query.ghost) ? await loadDrawing(req.query.ghost) : null;
    if (wanted) return res.json(wanted);
    const { rows } = await db.execute({
        sql: `SELECT id FROM solo_drawings WHERE slug = ? AND hidden = 0 AND (player_key IS NULL OR player_key != ?)
                AND ink >= ? AND COALESCE(score, 100) >= ? ORDER BY created_at DESC LIMIT ?`,
        args: [entry.slug, player ?? '', GHOST_INK, GHOST_SCORE, OPPONENT_POOL],
    });
    const pick = rows.length > 0 && randomInt(4) > 0 ? String(rows[randomInt(rows.length)]!.id) : randomInt(2) ? 'nova' : 'pip';
    return res.json(await loadDrawing(pick) ?? await loadDrawing('pip'));
});

duelsRouter.post('/api/duels', limited(20, 60), async (req, res) => {
    const entry = findWord(req.body?.slug);
    const name = signedName(req.body?.name);
    const strokes = sanitizeTimedStrokes(req.body?.strokes);
    const opponentId = typeof req.body?.opponentId === 'string' && ID_RE.test(req.body.opponentId) ? req.body.opponentId as string : '';
    const opponent = opponentId ? await loadDrawing(opponentId) : null;
    if (!entry || !name || !strokes || !opponent) return res.status(400).json({ ok: false, error: 'That drawing could not be saved.' });
    const wanted = req.body?.id;
    const [id, drawingId, now] = [typeof wanted === 'string' && /^[a-f0-9]{32}$/.test(wanted) ? wanted : randomUUID(), randomUUID(), Date.now()];
    // A retry after a lost connection finds the duel the first attempt made.
    const existing = await loadDuel(id, null);
    if (existing) return res.json(existing);
    const ai = await askAi(entry.word, id, req.body?.images);
    await db.batch([
        { sql: `INSERT INTO solo_drawings (id, slug, name, player_key, strokes, created_at, ink, score) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, args: [drawingId, entry.slug, name, hashPlayerKey(req.get('x-player-key')), JSON.stringify(strokes), now, strokes.reduce((sum, stroke) => sum + stroke.points.length, 0), ai?.left ?? null] },
        { sql: `INSERT OR IGNORE INTO solo_duels (id, slug, left_id, right_id, ai, created_at) VALUES (?, ?, ?, ?, ?, ?)`, args: [id, entry.slug, drawingId, opponent.id, ai ? JSON.stringify(ai) : null, now] },
        { sql: `DELETE FROM solo_duels WHERE created_at > 0 AND id NOT IN (SELECT id FROM solo_duels ORDER BY created_at DESC LIMIT ?)`, args: [KEEP_DUELS] },
        { sql: `DELETE FROM solo_drawings WHERE id NOT IN (SELECT left_id FROM solo_duels UNION SELECT right_id FROM solo_duels)`, args: [] },
    ], 'write');
    return res.status(201).json(await loadDuel(id, null));
});

/** A duel this visitor has not judged and did not draw, newest people first. */
duelsRouter.get('/api/duels/next', async (req, res) => {
    const voter = hashPlayerKey(req.get('x-player-key'));
    const skip = String(req.query.skip ?? '').split(',').filter((id) => ID_RE.test(id)).slice(0, 60);
    const { rows } = await db.execute({
        sql: `SELECT d.id, d.created_at FROM solo_duels d
              LEFT JOIN solo_drawings l ON l.id = d.left_id LEFT JOIN solo_drawings r ON r.id = d.right_id
              WHERE COALESCE(l.hidden, 0) = 0 AND COALESCE(r.hidden, 0) = 0
                AND COALESCE(l.player_key, '') != ? AND COALESCE(r.player_key, '') != ?
                AND NOT EXISTS (SELECT 1 FROM solo_votes v WHERE v.duel_id = d.id AND v.voter = ?)
                ${skip.length ? `AND d.id NOT IN (${skip.map(() => '?').join()})` : ''}
              ORDER BY (d.created_at > 0) DESC, d.left_votes + d.right_votes ASC, RANDOM() LIMIT 6`,
        args: [voter ?? '-', voter ?? '-', voter ?? '-', ...skip],
    });
    if (!rows.length) return res.json(null);
    // House duels only fill in when there is nobody left to judge.
    const people = rows.filter((row) => Number(row.created_at) > 0);
    const pool = people.length ? people : rows;
    return res.json(await loadDuel(String(pool[randomInt(pool.length)]!.id), voter));
});

/** What happened to this visitor's drawings, including fights their ghost had without them. */
duelsRouter.get('/api/duels/mine', async (req, res) => {
    const player = hashPlayerKey(req.get('x-player-key'));
    if (!player) return res.json({ duels: [], ghost: { fights: 0, wins: 0, losses: 0, latest: null } });
    const [mine, ghost] = await db.batch([
        {
            sql: `SELECT d.id, d.slug, d.left_votes, d.right_votes, d.ai, d.right_id, r.name AS rival FROM solo_duels d
                  JOIN solo_drawings l ON l.id = d.left_id LEFT JOIN solo_drawings r ON r.id = d.right_id
                  WHERE l.player_key = ? AND l.hidden = 0 ORDER BY d.created_at DESC LIMIT 12`,
            args: [player],
        },
        {
            sql: `SELECT d.id, d.left_votes, d.right_votes, d.ai, l.name AS rival FROM solo_duels d
                  JOIN solo_drawings r ON r.id = d.right_id JOIN solo_drawings l ON l.id = d.left_id
                  WHERE r.player_key = ? AND COALESCE(l.player_key, '') != ? AND l.hidden = 0 ORDER BY d.created_at DESC`,
            args: [player, player],
        },
    ], 'read');
    // Same rule as live rounds: people first, the AI only settles a draw.
    const leads = (ghost?.rows ?? []).map((row) => {
        const ai = row.ai ? JSON.parse(String(row.ai)) as NonNullable<Duel['ai']> : null;
        return Number(row.right_votes) - Number(row.left_votes) || (ai ? ai.right - ai.left : 0);
    });
    return res.json({
        duels: (mine?.rows ?? []).flatMap((row) => {
            const entry = findWord(row.slug), rivalId = String(row.right_id);
            return entry ? [{ id: String(row.id), word: entry.word, rival: isHouse(rivalId) ? HOUSE[rivalId] : String(row.rival ?? 'Someone'), leftVotes: Number(row.left_votes), rightVotes: Number(row.right_votes) }] : [];
        }),
        ghost: { fights: leads.length, wins: leads.filter((lead) => lead > 0).length, losses: leads.filter((lead) => lead < 0).length, latest: ghost?.rows[0] ? { id: String(ghost.rows[0].id), rival: String(ghost.rows[0].rival) } : null },
    });
});

duelsRouter.post('/api/duels/:id/sign', async (req, res) => {
    const id = String(req.params.id), name = signedName(req.body?.name), player = hashPlayerKey(req.get('x-player-key'));
    if (!ID_RE.test(id) || !player || !name) return res.status(400).json({ ok: false, error: 'Use a name with 2 to 24 characters.' });
    await db.execute({ sql: `UPDATE solo_drawings SET name = ? WHERE player_key = ? AND id = (SELECT left_id FROM solo_duels WHERE id = ?)`, args: [name, player, id] });
    return res.status(204).end();
});

duelsRouter.get('/api/duels/:id', async (req, res) => {
    const duel = ID_RE.test(req.params.id) ? await loadDuel(req.params.id, hashPlayerKey(req.get('x-player-key'))) : null;
    return duel ? res.json(duel) : res.status(404).json({ ok: false, error: 'not found' });
});

duelsRouter.post('/api/duels/:id/vote', async (req, res) => {
    const id = String(req.params.id), side = req.body?.side as Side;
    const voter = hashPlayerKey(req.get('x-player-key'));
    if (!ID_RE.test(id) || !voter || (side !== 'left' && side !== 'right')) return res.status(400).json({ ok: false, error: 'invalid vote' });
    // Recounting from the votes keeps the tally right when two arrive together.
    const count = (which: Side) => `(SELECT COUNT(*) FROM solo_votes WHERE duel_id = solo_duels.id AND side = '${which}')`;
    await db.batch([
        { sql: `INSERT OR IGNORE INTO solo_votes (duel_id, voter, side) SELECT id, ?, ? FROM solo_duels WHERE id = ?`, args: [voter, side, id] },
        { sql: `UPDATE solo_duels SET left_votes = ${count('left')}, right_votes = ${count('right')} WHERE id = ?`, args: [id] },
    ], 'write');
    const { rows } = await db.execute({ sql: `SELECT left_votes, right_votes FROM solo_duels WHERE id = ?`, args: [id] });
    return rows[0] ? res.json({ leftVotes: Number(rows[0].left_votes), rightVotes: Number(rows[0].right_votes) }) : res.status(404).json({ ok: false, error: 'not found' });
});

duelsRouter.post('/api/duels/:id/report', limited(20, 60), async (req, res) => {
    const id = String(req.params.id), side = req.body?.side as Side;
    const reporter = hashPlayerKey(req.get('x-player-key'));
    if (!ID_RE.test(id) || !reporter || (side !== 'left' && side !== 'right')) return res.status(400).json({ ok: false, error: 'invalid report' });
    const { rows } = await db.execute({ sql: `SELECT left_id, right_id FROM solo_duels WHERE id = ?`, args: [id] });
    const drawing = rows[0] ? String(rows[0][`${side}_id`]) : '';
    if (!drawing || isHouse(drawing)) return res.status(204).end();
    await db.batch([
        { sql: `INSERT OR IGNORE INTO solo_reports (drawing_id, reporter) VALUES (?, ?)`, args: [drawing, reporter] },
        { sql: `UPDATE solo_drawings SET hidden = 1 WHERE id = ? AND (SELECT COUNT(*) FROM solo_reports WHERE drawing_id = ?) >= ?`, args: [drawing, drawing, REPORTS_TO_HIDE] },
    ], 'write');
    logSecurityEvent({ event: 'solo_report', severity: 'warn', source: req.ip, details: { drawing } });
    return res.status(204).end();
});
