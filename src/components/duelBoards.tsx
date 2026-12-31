import { useEffect, useRef, type ReactNode } from 'react';
import { lengthOf, paintCanvas, strokesOf } from '../solo/paint';
import type { Duel, TimedStroke } from '../solo/words';
import { Crown } from './crown';

type Side = 'left' | 'right';
interface Props { duel: Duel; replayMs?: number; /** Replay position from outside, 0 to 1. Without it the boards run their own replay. */ at?: number; winner?: Side | null; share?: number; heading: (side: Side) => ReactNode; children: (side: Side) => ReactNode; onPick?: (side: Side) => void }

/** Two finished drawings on their artists' halves. They redraw themselves quickly when they appear. */
export function DuelBoards({ duel, replayMs = 2600, at, winner, share, heading, children, onPick }: Props) {
    const canvases = useRef<Record<Side, HTMLCanvasElement | null>>({ left: null, right: null });
    useEffect(() => {
        const sides: Array<[Side, TimedStroke[]]> = [['left', strokesOf(duel.left, duel.slug)], ['right', strokesOf(duel.right, duel.slug)]];
        const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, start = performance.now();
        let job = 0;
        const paint = (part: number) => { for (const [side, strokes] of sides) { const canvas = canvases.current[side]; if (canvas) paintCanvas(canvas, strokes, part >= 1 ? Infinity : lengthOf(strokes) * part); } };
        const frame = (now: number) => { const part = calm ? 1 : Math.min(1, (now - start) / replayMs); paint(part); job = part < 1 ? requestAnimationFrame(frame) : 0; };
        if (at === undefined) job = requestAnimationFrame(frame); else paint(at);
        const resize = new ResizeObserver(() => { if (!job) paint(at ?? 1); });
        for (const canvas of Object.values(canvases.current)) if (canvas) resize.observe(canvas);
        return () => { cancelAnimationFrame(job); resize.disconnect(); };
    }, [duel.id, duel.slug, duel.left, duel.right, replayMs, at]);
    return (
        <section className="split-ground boards" style={share === undefined ? undefined : { ['--at' as string]: `${50 + (Math.max(.1, Math.min(.9, share)) - .5) * 6}%` }}>
            {(['left', 'right'] as const).map(side => <article key={side} className={`board board-${side}${winner ? winner === side ? ' is-winner' : ' is-loser' : ''}`}>
                <div className="board-heading">{heading(side)}</div>
                <div className="board-paper">{winner === side && <Crown />}<canvas ref={element => { canvases.current[side] = element; }} role="img" aria-label={`${duel[side].name}’s drawing of ${duel.word}`} onClick={onPick && (() => onPick(side))} className={onPick ? 'is-pickable' : undefined} /></div>
                {children(side)}
            </article>)}
        </section>
    );
}
