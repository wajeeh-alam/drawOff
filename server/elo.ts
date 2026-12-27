/** Pure Elo arithmetic. No imports, so tests can load it directly. */

export const START_RATING = 1000;
export const MIN_RATING = 100;
/** A player's first rounds move the rating faster so it settles quickly. */
export const PLACEMENT_GAMES = 10;
const K_PLACEMENT = 40;
const K_SETTLED = 24;

export type Outcome = 'left' | 'right' | 'tie';
export interface PlayerRating { rating: number; games: number }

/** Probability that `a` beats `b`. */
export function expectedScore(a: number, b: number): number {
    return 1 / (1 + 10 ** ((b - a) / 400));
}

export function nextRating(player: PlayerRating, opponentRating: number, score: 0 | 0.5 | 1): number {
    const k = player.games < PLACEMENT_GAMES ? K_PLACEMENT : K_SETTLED;
    return Math.max(MIN_RATING, Math.round(player.rating + k * (score - expectedScore(player.rating, opponentRating))));
}

export function rateMatch(left: PlayerRating, right: PlayerRating, outcome: Outcome): { left: number; right: number } {
    const leftScore = outcome === 'left' ? 1 : outcome === 'tie' ? 0.5 : 0;
    return {
        left: nextRating(left, right.rating, leftScore),
        right: nextRating(right, left.rating, (1 - leftScore) as 0 | 0.5 | 1),
    };
}

export const MATCH_RATING_BAND = 200;

/**
 * Rooms near the player's rating come first. Within each group the fullest
 * room wins, and a far-off room still beats waiting alone.
 */
export function pickRoom(rooms: Array<{ id: string; size: number; rating: number }>, rating: number): string | null {
    const near = (room: { rating: number }) => Math.abs(room.rating - rating) <= MATCH_RATING_BAND;
    return rooms.toSorted((a, b) => Number(near(b)) - Number(near(a)) || b.size - a.size)[0]?.id ?? null;
}
