import { getPlayerKey } from '../utils/playerKey';
import { dayNumber, type Duel, type GhostDrawing, type TimedStroke } from './words';

async function call<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`/api/duels${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-player-key': getPlayerKey() ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw Object.assign(new Error((await response.json().catch(() => null))?.error ?? 'That didn’t work. Try again.'), { status: response.status });
    return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}
export const findOpponent = (slug: string, ghost?: string | null) => call<GhostDrawing>(`/opponent?word=${slug}${ghost ? `&ghost=${encodeURIComponent(ghost)}` : ''}`);
export const saveDuel = (body: { slug: string; name: string; strokes: TimedStroke[]; opponentId: string; images?: { left: string; right: string } }) => call<Duel>('', body);
export const loadDuel = (id: string) => call<Duel>(`/${encodeURIComponent(id)}`);
export const nextDuel = (skip: string[]) => call<Duel | null>(`/next?skip=${skip.slice(-60).join()}`);
export const voteDuel = (id: string, side: 'left' | 'right') => call<{ leftVotes: number; rightVotes: number }>(`/${id}/vote`, { side });
export const reportDrawing = (id: string, side: 'left' | 'right') => call<void>(`/${id}/report`, { side });

/* What this browser remembers: its own duels, and how many days in a row it drew. */
const MINE = 'drawoff-my-duels', STREAK = 'drawoff-daily-streak';
const read = <T>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? '') as T; } catch { return fallback; } };
const write = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is blocked; nothing is remembered */ } };
export const myDuels = () => read<string[]>(MINE, []);
export function rememberDuel(id: string) {
    write(MINE, [id, ...myDuels().filter(known => known !== id)].slice(0, 20));
    const today = dayNumber(), { day, count } = read(STREAK, { day: 0, count: 0 });
    if (day !== today) write(STREAK, { day: today, count: day === today - 1 ? count + 1 : 1 });
}
export const drawnToday = () => read(STREAK, { day: 0, count: 0 }).day === dayNumber();
export function dailyStreak() { const { day, count } = read(STREAK, { day: 0, count: 0 }); return day >= dayNumber() - 1 ? count : 0; }
