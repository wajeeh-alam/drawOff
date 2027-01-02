/**
 * Round capture for the reel studio.
 *
 * While a round is played, a RoundRecorder logs every accepted stroke, undo,
 * redo, and vote with its time since the round started. When the round ends,
 * the log and the result are saved as one JSON row, so the studio
 * (studio/, run locally) can replay the round as a timelapse video.
 *
 * Capturing never blocks or fails a round: oversized captures are dropped and
 * database errors are only logged.
 */

import { timingSafeEqual } from 'node:crypto';
import type { Stroke } from '../src/types/canvas.types.js';
import type { Marks } from '../src/solo/words.js';
import { db } from './db.js';

type Side = 'left' | 'right';

export type CaptureEvent =
    | { t: number; side: Side; op: 'draw'; stroke: Stroke }
    | { t: number; side: Side; op: 'undo' | 'redo' };

export interface CaptureVote {
    t: number;
    /** Anonymous judge number within the round. */
    voter: number;
    vote: Side;
}

export interface RoundCapture {
    version: 1;
    id: string;
    createdAt: number;
    visibility: 'public' | 'private';
    roundNumber: number;
    prompt: string;
    drawingMs: number;
    votingMs: number;
    /** Time from round start to the end of drawing. Voting starts here. */
    votingStartsAt: number;
    left: { name: string };
    right: { name: string };
    events: CaptureEvent[];
    votes: CaptureVote[];
    result: {
        winner: Side | 'tie';
        /** Judges' votes, without the AI's. */
        leftVotes: number;
        rightVotes: number;
        leftScore: number | null;
        rightScore: number | null;
        leftReasoning: string | null;
        rightReasoning: string | null;
        /** Missing in rounds from before the judge gave marks. */
        leftMarks?: Marks | null;
        rightMarks?: Marks | null;
    };
}

const ENABLED = process.env.REEL_CAPTURE !== 'off';
const KEEP = (() => {
    const raw = Number(process.env.REEL_CAPTURE_LIMIT);
    return Number.isInteger(raw) && raw > 0 ? raw : 500;
})();
/** Serialized size ceiling per round. A normal round is well under 300 KB. */
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;

const round1 = (value: number) => Math.round(value * 10) / 10;

export class RoundRecorder {
    readonly events: CaptureEvent[] = [];
    readonly votes: CaptureVote[] = [];
    private voters = new Map<string, number>();

    constructor(readonly startedAt = Date.now()) {}

    private now() {
        return Math.max(0, Date.now() - this.startedAt);
    }

    draw(side: Side, stroke: Stroke) {
        this.events.push({
            t: this.now(),
            side,
            op: 'draw',
            stroke: { ...stroke, points: stroke.points.map((p) => ({ x: round1(p.x), y: round1(p.y) })) },
        });
    }

    undo(side: Side) {
        this.events.push({ t: this.now(), side, op: 'undo' });
    }

    redo(side: Side) {
        this.events.push({ t: this.now(), side, op: 'redo' });
    }

    vote(voterKey: string, vote: Side) {
        if (!this.voters.has(voterKey)) this.voters.set(voterKey, this.voters.size + 1);
        this.votes.push({ t: this.now(), voter: this.voters.get(voterKey)!, vote });
    }
}

export function captureEnabled() {
    return ENABLED;
}

export async function initReelsDb() {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS round_captures (
            id TEXT PRIMARY KEY,
            created_at INTEGER NOT NULL,
            prompt TEXT NOT NULL,
            data TEXT NOT NULL
        )
    `);
    await db.execute(`CREATE INDEX IF NOT EXISTS round_captures_by_time ON round_captures (created_at)`);
}

/** Saves a finished round. Rounds where nobody drew are not worth a reel. */
export async function saveCapture(capture: RoundCapture): Promise<boolean> {
    if (!capture.events.some((event) => event.op === 'draw')) return false;
    const data = JSON.stringify(capture);
    if (Buffer.byteLength(data) > MAX_CAPTURE_BYTES) return false;
    await db.batch([
        {
            sql: `INSERT OR IGNORE INTO round_captures (id, created_at, prompt, data) VALUES (?, ?, ?, ?)`,
            args: [capture.id, capture.createdAt, capture.prompt, data],
        },
        {
            sql: `DELETE FROM round_captures WHERE id NOT IN (SELECT id FROM round_captures ORDER BY created_at DESC LIMIT ?)`,
            args: [KEEP],
        },
    ]);
    return true;
}

/** Oldest first, strictly after `after`, so the studio can page forwards. */
export async function listCaptures(after: number, limit: number): Promise<RoundCapture[]> {
    const result = await db.execute(
        `SELECT data FROM round_captures WHERE created_at > ? ORDER BY created_at ASC LIMIT ?`,
        [after, limit]
    );
    return (result.rows ?? []).flatMap((row) => {
        try {
            return [JSON.parse(String(row.data)) as RoundCapture];
        } catch {
            return [];
        }
    });
}

/**
 * The studio authenticates with REELS_TOKEN. Without a token of at least 16
 * characters the endpoint is disabled.
 */
export function reelsTokenMatches(header: unknown): boolean | null {
    const expected = process.env.REELS_TOKEN ?? '';
    if (expected.length < 16) return null;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
    const given = Buffer.from(header.slice('Bearer '.length));
    const wanted = Buffer.from(expected);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
}
