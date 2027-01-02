/** Words for ghost duels. Each one has a drawing by both house artists, so an opponent is always ready. Shared with the server. */
export const SOLO_WORDS = [
    { slug: 'bunny', word: 'Bunny' },
    { slug: 'sunflower', word: 'Sunflower' },
    { slug: 'birthday-cake', word: 'Birthday Cake' },
    { slug: 'snowman', word: 'Snowman' },
    { slug: 'rocket', word: 'Rocket' },
    { slug: 'bear', word: 'Bear' },
    { slug: 'lighthouse', word: 'Lighthouse' },
    { slug: 'penguin', word: 'Penguin' },
    { slug: 'hot-air-balloon', word: 'Hot-Air Balloon' },
    { slug: 'sailboat', word: 'Sailboat' },
    { slug: 'cactus', word: 'Cactus' },
    { slug: 'ice-cream', word: 'Ice Cream' },
] as const;

export const SOLO_ROUND_MS = 60_000;

/** Everyone gets the same word on the same UTC day. */
export const dayNumber = (now = Date.now()) => Math.floor(now / 86_400_000);
export const wordOfTheDay = (now = Date.now()) => SOLO_WORDS[(dayNumber(now) * 5 + 3) % SOLO_WORDS.length]!;
export const findWord = (slug: unknown) => SOLO_WORDS.find(entry => entry.slug === slug);

/** A stroke that remembers when it was drawn, in milliseconds since the round began. */
export interface TimedStroke {
    type: 'brush' | 'eraser';
    colour: string;
    width: number;
    from: number;
    to: number;
    points: Array<[x: number, y: number, lifted?: boolean]>;
}
/** `strokes` is null for a house artist: the browser draws those itself. */
export interface GhostDrawing { id: string; name: string; house: boolean; strokes: TimedStroke[] | null }
/** The AI judge's marks, 0 to 10: does it read as the prompt, is it well drawn, is it fun. */
export interface Marks { likeness: number; craft: number; spark: number }
export interface Duel {
    id: string;
    slug: string;
    word: string;
    left: GhostDrawing;
    right: GhostDrawing;
    leftVotes: number;
    rightVotes: number;
    /** The AI's verdict, when it could compare both drawings. */
    /** Duels judged before marks existed don't have them. */
    ai: { left: number; right: number; leftReason: string | null; rightReason: string | null; leftMarks?: Marks | null; rightMarks?: Marks | null } | null;
    /** What this visitor picked, once they have. */
    vote?: 'left' | 'right' | null;
}
