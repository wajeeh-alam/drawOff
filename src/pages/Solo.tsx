import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Countdown } from '../components/countdown';
import { DrawingTools } from '../components/drawingTools';
import type { Brush } from '../types/canvas.types';
import { DuelResult } from '../components/duelResult';
import { GameBar } from '../components/gameBar';
import { LeaveSheet } from '../components/leaveSheet';
import { NoticePage } from '../components/noticePage';
import { findOpponent, rememberDuel, saveDuel } from '../solo/api';
import { paintCanvas, strokesOf, toBase64 } from '../solo/paint';
import { findWord, SOLO_ROUND_MS, wordOfTheDay, type Duel, type GhostDrawing, type TimedStroke } from '../solo/words';
import { canvasPoint } from '../utils/canvasUtils';
import { signature } from '../utils/playerName';
import { useLeaveGuard } from '../utils/useLeaveGuard';
import { play, playMusic, scratch, stopScratch } from '../utils/sound';

const COUNTDOWN_MS = 3_500;
const SAVED = 'drawoff-solo-round';
interface SavedRound { slug: string; ghostId: string; startsAt: number; strokes: TimedStroke[] }
/** A refresh should not cost anyone their drawing. */
function unfinished(slug: string): SavedRound | null {
    try {
        const saved = JSON.parse(sessionStorage.getItem(SAVED) ?? 'null') as SavedRound | null;
        return saved?.slug === slug && Date.now() < saved.startsAt + SOLO_ROUND_MS - 1_000 ? saved : null;
    } catch { return null; }
}
interface RoundProps { slug: string; ghostId?: string | null; notice?: string; onLeave: (event: MouseEvent) => void; onAgain: (slug: string) => void }

/** One player, one word, sixty seconds, and somebody else's hand drawing next to yours. */
export function SoloRound({ slug, ghostId, notice, onLeave, onAgain }: RoundProps) {
    const entry = findWord(slug) ?? wordOfTheDay();
    const [ghost, setGhost] = useState<GhostDrawing | null>(null);
    const [startsAt, setStartsAt] = useState(0);
    const [seconds, setSeconds] = useState<number | null>(null);
    const [open, setOpen] = useState(false);
    const [phase, setPhase] = useState<'drawing' | 'sending' | 'result'>('drawing');
    const [duel, setDuel] = useState<Duel | null>(null);
    const [error, setError] = useState('');
    const [brush, setBrush] = useState<Brush>({ tool: 'brush', colour: '#1b1840', width: 10 });
    const [me] = useState(signature);
    // Chosen here, so sending the same drawing twice still makes one duel.
    const [duelId] = useState(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''));
    const [saved] = useState(() => unfinished(entry.slug));
    const [drawn, setDrawn] = useState(saved?.strokes.length ?? 0);
    const [hint, setHint] = useState('');
    const mine = useRef<HTMLCanvasElement>(null), theirs = useRef<HTMLCanvasElement>(null);
    const strokes = useRef<TimedStroke[]>(saved?.strokes ?? []), undone = useRef<TimedStroke[]>([]), active = useRef<TimedStroke | null>(null);
    const lastMove = useRef(0), sent = useRef(false);

    useEffect(() => {
        let stop = false;
        findOpponent(entry.slug, saved?.ghostId ?? ghostId).catch((): GhostDrawing => ({ id: 'pip', name: 'Pip', house: true, strokes: null })).then(found => { if (!stop) { setGhost(found); setStartsAt(saved?.startsAt ?? Date.now() + COUNTDOWN_MS); } });
        return () => { stop = true; };
    }, [entry.slug, ghostId, saved]);
    useEffect(() => {
        if (!ghost || phase !== 'drawing') return;
        try { sessionStorage.setItem(SAVED, JSON.stringify({ slug: entry.slug, ghostId: ghost.id, startsAt, strokes: strokes.current })); } catch { /* too large or blocked: a refresh starts over */ }
    }, [ghost, startsAt, drawn, phase, entry.slug]);
    // Leaving inside the app ends the round; only a refresh brings it back.
    useEffect(() => () => sessionStorage.removeItem(SAVED), []);

    const send = useCallback(async () => {
        if (!ghost) return;
        setError(''); setPhase('sending');
        try {
            const saved = await saveDuel({ id: duelId, slug: entry.slug, name: me.name, strokes: strokes.current, opponentId: ghost.id, images: { left: toBase64(strokes.current), right: toBase64(strokesOf(ghost, entry.slug)) } });
            rememberDuel(saved.id, entry.slug); setDuel(saved); setPhase('result');
        } catch (problem) { setError(problem instanceof Error ? problem.message : 'Your drawing could not be sent.'); }
    }, [entry.slug, ghost, me.name, duelId]);

    const finish = useCallback(() => {
        if (sent.current) return;
        sent.current = true;
        sessionStorage.removeItem(SAVED);
        if (active.current) { strokes.current.push(active.current); active.current = null; }
        stopScratch(); playMusic(null); play('pensDown'); setOpen(false);
        if (strokes.current.length) void send(); else setError('You didn’t draw anything, so there is nothing to judge.');
    }, [send]);

    /* The clock, the ghost's hand, and your own canvas. */
    useEffect(() => {
        if (!ghost || phase !== 'drawing') return;
        const theirStrokes = strokesOf(ghost, entry.slug);
        let job = 0;
        const frame = () => {
            const now = Date.now() - startsAt;
            if (theirs.current) paintCanvas(theirs.current, theirStrokes, now);
            if (mine.current) paintCanvas(mine.current, active.current ? [...strokes.current, active.current] : strokes.current);
            setSeconds(Math.max(0, Math.min(60, Math.ceil((SOLO_ROUND_MS - now) / 1000))));
            setOpen(now >= 0 && now < SOLO_ROUND_MS);
            if (now >= SOLO_ROUND_MS) finish(); else job = requestAnimationFrame(frame);
        };
        job = requestAnimationFrame(frame);
        return () => cancelAnimationFrame(job);
    }, [ghost, startsAt, phase, entry.slug, finish]);

    useEffect(() => { if (open) play('start'); }, [open]);
    useEffect(() => {
        if (!open || seconds === null) return;
        playMusic(seconds <= 15 ? 'hurry' : 'drawing');
        if (seconds > 0 && seconds <= 10) play(seconds <= 3 ? 'lastTick' : 'tick');
    }, [open, seconds]);
    useEffect(() => () => { playMusic(null); stopScratch(); }, []);

    const at = (event: PointerEvent<HTMLCanvasElement>): [number, number] => { const { x, y } = canvasPoint(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect()); return [x, y]; };
    const down = (event: PointerEvent<HTMLCanvasElement>) => {
        if (!open || active.current || (event.button !== 0 && event.button !== 2)) return;
        event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
        const now = Date.now() - startsAt;
        active.current = { type: event.button === 2 || brush.tool === 'eraser' ? 'eraser' : 'brush', colour: brush.colour, width: brush.width, from: now, to: now, points: [at(event)] };
    };
    const move = (event: PointerEvent<HTMLCanvasElement>) => {
        const stroke = active.current;
        if (!stroke) return;
        const point = at(event), last = stroke.points[stroke.points.length - 1], distance = Math.hypot(point[0] - last[0], point[1] - last[1]);
        if (distance < 2.5 || stroke.points.length > 1500) return;
        stroke.points.push(point); stroke.to = Math.min(SOLO_ROUND_MS, Date.now() - startsAt);
        scratch(distance, event.timeStamp - lastMove.current, stroke.type === 'eraser'); lastMove.current = event.timeStamp;
    };
    const up = () => { stopScratch(); if (!active.current) return; strokes.current.push(active.current); undone.current = []; active.current = null; setHint(''); setDrawn(strokes.current.length); };
    const undo = () => { const last = strokes.current.pop(); if (last) { undone.current.push(last); play('undo'); setDrawn(strokes.current.length); } };
    const redo = () => { const last = undone.current.pop(); if (last) { strokes.current.push(last); play('undo'); setDrawn(strokes.current.length); } };

    const sheet = useRef<HTMLDialogElement>(null);
    const [leaveClick, setLeaveClick] = useState<MouseEvent | null>(null);
    const losing = phase === 'drawing' && drawn > 0 && !error;
    useLeaveGuard(losing, () => { if (!sheet.current?.open) sheet.current?.showModal(); });
    const askToLeave = (event: MouseEvent) => { event.preventDefault(); setLeaveClick(event); if (losing) sheet.current?.showModal(); else onLeave(event); };

    if (phase === 'result' && duel) return <DuelResult duel={duel} fresh unsigned={me.made} notice={notice} onLeave={onLeave} onAgain={onAgain} />;
    return (
        <main className={`game solo phase-drawing${phase === 'sending' ? ' is-sending' : ''}`}>
            <GameBar title={entry.word} clock={phase === 'sending' ? null : seconds ?? 60} late={open && (seconds ?? 60) <= 10} onLeave={askToLeave} problem={Boolean(error)}
                note={error || notice || (phase === 'sending' ? 'Pens down. Sending both drawings to the judges…' : ghost ? `${ghost.name} is drawing it too. Beat them.` : 'Finding someone to draw against…')} />
            <section className="split-ground boards">
                <article className="board board-left is-mine">
                    <div className="board-heading"><h2>{me.name}<small>You</small></h2></div>
                    <div className="board-paper"><canvas ref={mine} aria-label="Your canvas" style={{ touchAction: 'none' }} onContextMenu={event => event.preventDefault()} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} /></div>
                    {error ? <div className="board-actions">{drawn > 0 && <button className="btn btn-main" onClick={() => void send()}>Send it again</button>}<button className="btn btn-light" onClick={() => onAgain(entry.slug)}>Draw it again</button></div>
                        : <DrawingTools brush={brush} onBrush={setBrush} onUndo={undo} onRedo={redo} disabled={!open} onDone={() => { if (drawn > 0) finish(); else setHint('Draw something first. Then you can be done.'); }} />}
                    {hint && !error && <p className="board-note" role="status">{hint}</p>}
                </article>
                <article className="board board-right">
                    <div className="board-heading"><h2>{ghost?.name ?? '…'}<small>Recorded</small></h2></div>
                    <div className="board-paper"><canvas ref={theirs} role="img" aria-label={ghost ? `${ghost.name} drawing ${entry.word}` : ''} /></div>
                </article>
            </section>
            {ghost && phase === 'drawing' && !error && <Countdown word={entry.word} startsAt={startsAt} />}
            <LeaveSheet sheet={sheet} title="Leave your drawing?" text="It isn’t finished, so it will be lost." onLeave={() => onLeave(leaveClick ?? ({ preventDefault() {} } as MouseEvent))} />
        </main>
    );
}

export default function Solo() {
    const { slug } = useParams();
    const [query] = useSearchParams();
    const navigate = useNavigate();
    const [round, setRound] = useState(0);
    const word = findWord(slug) ?? wordOfTheDay();
    useEffect(() => { document.title = `Draw ${word.word} · drawOff`; }, [word.word]);
    if (slug && !findWord(slug)) return <NoticePage><h1>No such word.</h1><p className="lede">Try today’s instead: {wordOfTheDay().word}.</p><Link className="btn btn-main" to="/solo">Draw today’s word</Link></NoticePage>;
    return <SoloRound key={`${word.slug}-${round}`} slug={word.slug} ghostId={round === 0 ? query.get('ghost') : null}
        onLeave={event => { event.preventDefault(); navigate('/'); }} onAgain={next => { setRound(count => count + 1); navigate(`/solo/${next}`, { replace: true }); }} />;
}
