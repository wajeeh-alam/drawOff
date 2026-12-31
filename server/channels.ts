/**
 * Where visitors came from, whether they played, and whether they came back.
 *
 * A visitor is the hash of the browser's player key (see rating.ts), so there
 * are no cookies, IP addresses, or full referrer URLs here. A visitor belongs
 * to the first channel that brought them, permanently.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';

const HOUR = 60 * 60_000;
/** Page loads closer together than this are one visit. */
const VISIT_GAP_MS = HOUR / 2;
/** "Came back" means a visit at least this long after the first round. */
const RETURN_AFTER_MS = 12 * HOUR;
/** The return rate gives every player the same window, so old and new channels compare fairly. */
const RETURN_WINDOW_MS = 72 * HOUR;
const MIN_ADMIN_KEY_LENGTH = 16;

const ALIASES: Record<string, string> = { twitter: 'x', ig: 'instagram', yt: 'youtube', fb: 'facebook' };
const REFERRERS: Array<[RegExp, string]> = [
    [/(^|\.)tiktok\.com$|^com\.zhiliaoapp\.musically$/, 'tiktok'],
    [/(^|\.)instagram\.com$|^com\.instagram\./, 'instagram'],
    [/(^|\.)(youtube\.com|youtu\.be)$|^com\.google\.android\.youtube$/, 'youtube'],
    [/(^|\.)reddit\.com$|^com\.reddit\./, 'reddit'],
    [/(^|\.)(x\.com|twitter\.com|t\.co)$|^com\.twitter\./, 'x'],
    [/(^|\.)(discord\.com|discordapp\.com)$|^com\.discord$/, 'discord'],
    [/(^|\.)(facebook\.com|fb\.com)$|^com\.facebook\./, 'facebook'],
    [/(^|\.)google\.[a-z.]+$|^com\.google\.android\.googlequicksearchbox$/, 'google'],
];

function label(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/** Tagged link first, then a shared room link, then the referring site. */
export function channelOf(landing: Record<string, unknown>): { source: string; campaign: string } {
    const tag = label(landing.ref);
    const campaign = label(landing.campaign);
    if (tag) return { source: ALIASES[tag] ?? tag, campaign };
    if (typeof landing.path === 'string' && /^\/game\/./.test(landing.path)) return { source: 'invite', campaign };
    try {
        const host = new URL(String(landing.referrer)).hostname.toLowerCase().replace(/^www\./, '');
        const known = REFERRERS.find(([pattern]) => pattern.test(host))?.[1];
        return { source: known ?? (label(host) || 'direct'), campaign };
    } catch {
        return { source: 'direct', campaign };
    }
}

const addVisitor = (visitor: string, source: string, campaign: string, now: number) => ({
    sql: 'INSERT OR IGNORE INTO visitors (visitor, source, campaign, first_seen_at) VALUES (?, ?, ?, ?)',
    args: [visitor, source, campaign, now],
});
const addVisit = (visitor: string, now: number) => ({
    sql: `INSERT INTO visits (visitor, at) SELECT ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM visits WHERE visitor = ? AND at > ?)`,
    args: [visitor, now, visitor, now - VISIT_GAP_MS],
});

export async function recordVisit(visitor: string, landing: Record<string, unknown>): Promise<void> {
    const { source, campaign } = channelOf(landing);
    const now = Date.now();
    await db.batch([addVisitor(visitor, source, campaign, now), addVisit(visitor, now)], 'write');
}

export interface RoundPlayer { visitor: string; role: string }

/** Save who drew or voted in a finished round. A database failure never blocks play. */
export function recordRound(roundId: string, players: RoundPlayer[]): void {
    if (players.length === 0) return;
    const now = Date.now();
    db.batch(players.flatMap(({ visitor, role }) => [
        // Only takes effect when the browser blocked the visit request.
        addVisitor(visitor, 'unknown', '', now),
        addVisit(visitor, now),
        {
            sql: 'INSERT OR IGNORE INTO plays (round_id, visitor, role, played_at) VALUES (?, ?, ?, ?)',
            args: [roundId, visitor, role, now],
        },
    ]), 'write').catch((error: unknown) => {
        console.error('Failed to record round:', error instanceof Error ? error.message : error);
    });
}

export function adminEnabled(): boolean {
    return (process.env.ADMIN_KEY ?? '').length >= MIN_ADMIN_KEY_LENGTH;
}

export function isAdmin(authorization: string | undefined): boolean {
    if (!adminEnabled()) return false;
    const digest = (value: string) => createHash('sha256').update(value).digest();
    return timingSafeEqual(digest(authorization ?? ''), digest(`Bearer ${process.env.ADMIN_KEY}`));
}

/** One row per channel, or per channel and campaign, for people first seen since `since`. */
async function report(since: number, byCampaign: boolean) {
    const now = Date.now();
    const settled = now - RETURN_WINDOW_MS;
    const group = byCampaign ? 'source, campaign' : 'source';
    const { rows } = await db.execute({
        sql: `
            WITH first_play AS (
                SELECT visitor, MIN(played_at) AS played, COUNT(*) AS rounds FROM plays GROUP BY visitor
            ), people AS (
                SELECT v.source, v.campaign, p.played, p.rounds,
                       (SELECT MIN(at) FROM visits WHERE visitor = v.visitor AND at >= p.played + ?) AS returned
                FROM visitors v LEFT JOIN first_play p ON p.visitor = v.visitor
                WHERE v.first_seen_at >= ?
            )
            SELECT ${group}, COUNT(*) AS visitors, COUNT(played) AS players, COUNT(returned) AS returned,
                   COALESCE(SUM(rounds), 0) AS rounds,
                   COALESCE(SUM(played <= ?), 0) AS settled_players,
                   COALESCE(SUM(played <= ? AND returned <= played + ?), 0) AS settled_returned
            FROM people ${byCampaign ? "WHERE campaign <> ''" : ''}
            GROUP BY ${group} ORDER BY players DESC, visitors DESC, source LIMIT 200`,
        args: [RETURN_AFTER_MS, since, settled, settled, RETURN_WINDOW_MS],
    });
    return rows.map((row) => ({
        source: String(row.source),
        ...(byCampaign ? { campaign: String(row.campaign) } : {}),
        visitors: Number(row.visitors),
        players: Number(row.players),
        returned: Number(row.returned),
        rounds: Number(row.rounds),
        settledPlayers: Number(row.settled_players),
        settledReturned: Number(row.settled_returned),
    }));
}

export async function getChannels(days: number) {
    const since = days > 0 ? Date.now() - days * 24 * HOUR : 0;
    return { channels: await report(since, false), campaigns: await report(since, true) };
}
