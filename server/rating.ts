/**
 * Elo ratings for public matchmaking rounds.
 *
 * There are no accounts. A browser keeps a random player key; only its SHA-256
 * hash is stored, and neither the key nor the hash is ever sent to other
 * players. Knowing a key is what proves ownership of a rating.
 */

import { createHash } from 'node:crypto';
import { db } from './db.js';
import { rateMatch, START_RATING, type Outcome, type PlayerRating } from './elo.js';

export const LEADERBOARD_MIN_GAMES = 3;
const PLAYER_KEY_RE = /^[a-f0-9]{48}$/;

export interface RatedArtist { key: string; playerId: string; displayName: string }
export interface RatingChange { playerId: string; displayName: string; before: number; rating: number; delta: number }

/** Hash a client-supplied key, or null when it is missing or malformed. */
export function hashPlayerKey(value: unknown): string | null {
    if (typeof value !== 'string' || !PLAYER_KEY_RE.test(value)) return null;
    return createHash('sha256').update(value).digest('hex');
}

export async function getRating(key: string | null): Promise<PlayerRating> {
    if (!key) return { rating: START_RATING, games: 0 };
    const { rows } = await db.execute({ sql: 'SELECT rating, games FROM ratings WHERE player_key = ?', args: [key] });
    const row = rows[0];
    return row ? { rating: Number(row.rating), games: Number(row.games) } : { rating: START_RATING, games: 0 };
}

// Each update reads both ratings before writing, so updates run one at a time.
let queue: Promise<unknown> = Promise.resolve();

export function recordMatch(matchId: string, left: RatedArtist, right: RatedArtist, outcome: Outcome): Promise<RatingChange[]> {
    const job = queue.then(async () => {
        const [l, r] = [await getRating(left.key), await getRating(right.key)];
        const next = rateMatch(l, r, outcome);
        const now = Date.now();
        const upsert = (artist: RatedArtist, rating: number, won: boolean, lost: boolean) => ({
            sql: `INSERT INTO ratings (player_key, display_name, rating, games, wins, losses, updated_at)
                  VALUES (?, ?, ?, 1, ?, ?, ?)
                  ON CONFLICT(player_key) DO UPDATE SET
                    display_name = excluded.display_name, rating = excluded.rating, games = games + 1,
                    wins = wins + excluded.wins, losses = losses + excluded.losses, updated_at = excluded.updated_at`,
            args: [artist.key, artist.displayName, rating, won ? 1 : 0, lost ? 1 : 0, now],
        });
        // One atomic batch. A repeated match id fails the insert and rolls back
        // the whole batch, so a round can never be rated twice.
        await db.batch([
            {
                sql: `INSERT INTO rated_matches (match_id, left_key, right_key, outcome, left_before, left_after, right_before, right_after, played_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                args: [matchId, left.key, right.key, outcome, l.rating, next.left, r.rating, next.right, now],
            },
            upsert(left, next.left, outcome === 'left', outcome === 'right'),
            upsert(right, next.right, outcome === 'right', outcome === 'left'),
        ], 'write');
        return [
            { playerId: left.playerId, displayName: left.displayName, before: l.rating, rating: next.left, delta: next.left - l.rating },
            { playerId: right.playerId, displayName: right.displayName, before: r.rating, rating: next.right, delta: next.right - r.rating },
        ];
    });
    queue = job.catch(() => undefined);
    return job;
}

export async function getLeaderboard(limit = 10) {
    const { rows } = await db.execute({
        sql: `SELECT display_name, rating, games, wins, losses FROM ratings
              WHERE games >= ? ORDER BY rating DESC, games DESC, updated_at ASC LIMIT ?`,
        args: [LEADERBOARD_MIN_GAMES, limit],
    });
    return rows.map((row, index) => ({
        rank: index + 1,
        displayName: String(row.display_name),
        rating: Number(row.rating),
        games: Number(row.games),
        wins: Number(row.wins),
        losses: Number(row.losses),
    }));
}
