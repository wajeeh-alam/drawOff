import { getPlayerKey } from '../utils/playerKey';
import { dayNumber, SOLO_WORDS, wordOfTheDay, type Duel, type GhostDrawing, type TimedStroke } from './words';

async function call<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`/api/duels${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-player-key': getPlayerKey() ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => { throw new Error(path === '' ? 'We lost the connection. Your drawing is safe here, so try again.' : 'We can’t reach the game right now. Try again in a moment.'); });
    if (!response.ok) throw Object.assign(new Error((await response.json().catch(() => null))?.error ?? 'That didn’t work. Try again.'), { status: response.status });
    return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}
export const findOpponent = (slug: string, ghost?: string | null) => call<GhostDrawing>(`/opponent?word=${slug}${ghost ? `&ghost=${encodeURIComponent(ghost)}` : ''}`);
export const saveDuel = (body: { id: string; slug: string; name: string; strokes: TimedStroke[]; opponentId: string; images?: { left: string; right: string } }) => call<Duel>('', body);
export const loadDuel = (id: string) => call<Duel>(`/${encodeURIComponent(id)}`);
export const nextDuel = (skip: string[]) => call<Duel | null>(`/next?skip=${skip.slice(-60).join()}`);
export const voteDuel = (id: string, side: 'left' | 'right') => call<{ leftVotes: number; rightVotes: number }>(`/${id}/vote`, { side });
export const signDuel = (id: string, name: string) => call<void>(`/${id}/sign`, { name });
export interface MyDuel { id: string; word: string; rival: string; leftVotes: number; rightVotes: number }
export interface MyRecord { duels: MyDuel[]; ghost: { fights: number; wins: number; losses: number; latest: { id: string; rival: string } | null } }
export const loadMine = () => call<MyRecord>('/mine');
export const reportDrawing = (id: string, side: 'left' | 'right') => call<void>(`/${id}/report`, { side });

/* What this browser remembers: its own duels, and how many days in a row it drew. */
const MINE = 'drawoff-my-duels', STREAK = 'drawoff-daily-streak', SEEN = 'drawoff-duels-seen', WORDS = 'drawoff-words-today';
const read = <T>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? '') as T; } catch { return fallback; } };
const write = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is blocked; nothing is remembered */ } };
export const myDuels = () => read<string[]>(MINE, []);
/** Today's words, in order: the shared one first, then on through the list. */
const drawnWords = () => { const { day, slugs } = read<{ day: number; slugs: string[] }>(WORDS, { day: 0, slugs: [] }); return day === dayNumber() ? slugs : []; };
export const wordsDone = () => drawnWords().map(slug => SOLO_WORDS.find(entry => entry.slug === slug)?.word ?? slug);
/** The one answer to "what next", for the home page and the result screen alike. */
export function nextWord() {
    const from = SOLO_WORDS.findIndex(entry => entry.slug === wordOfTheDay().slug), done = drawnWords();
    const order = SOLO_WORDS.map((_, step) => SOLO_WORDS[(from + step) % SOLO_WORDS.length]);
    return order.find(entry => !done.includes(entry.slug)) ?? order[0];
}
export function rememberDuel(id: string, slug: string) {
    write(WORDS, { day: dayNumber(), slugs: [...drawnWords().filter(known => known !== slug), slug] });
    write(MINE, [id, ...myDuels().filter(known => known !== id)].slice(0, 20));
    const today = dayNumber(), { day, count } = read(STREAK, { day: 0, count: 0 });
    if (day !== today) write(STREAK, { day: today, count: day === today - 1 ? count + 1 : 1 });
}
export const drawnToday = () => read(STREAK, { day: 0, count: 0 }).day === dayNumber();
export function dailyStreak() { const { day, count } = read(STREAK, { day: 0, count: 0 }); return day >= dayNumber() - 1 ? count : 0; }

/** What is new since this browser last looked. Looking counts as having seen it. */
export function whatIsNew(record: MyRecord): { votes: number; duel: MyDuel | null; fights: number; wins: number; losses: number } {
    const seen = read<{ votes: Record<string, number>; fights: number; wins: number; losses: number }>(SEEN, { votes: {}, fights: 0, wins: 0, losses: 0 });
    const fresh = record.duels.map(duel => ({ duel, votes: duel.leftVotes + duel.rightVotes - (seen.votes[duel.id] ?? 0) })).sort((a, b) => b.votes - a.votes)[0];
    write(SEEN, { votes: Object.fromEntries(record.duels.map(duel => [duel.id, duel.leftVotes + duel.rightVotes])), fights: record.ghost.fights, wins: record.ghost.wins, losses: record.ghost.losses });
    return { votes: Math.max(0, fresh?.votes ?? 0), duel: fresh && fresh.votes > 0 ? fresh.duel : null, fights: Math.max(0, record.ghost.fights - seen.fights), wins: Math.max(0, record.ghost.wins - seen.wins), losses: Math.max(0, record.ghost.losses - seen.losses) };
}
