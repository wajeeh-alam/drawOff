import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { dailyStreak, drawnToday, loadDuel, myDuels } from '../solo/api';
import { houseDrawing } from '../solo/house';
import { paintCanvas } from '../solo/paint';
import { wordAfter, wordOfTheDay, type Duel } from '../solo/words';

const LOOP_MS = 7_500, HOLD_MS = 2_500;

/** The way in for someone with nobody to play: today's word, being drawn right now. */
export function TodayDuel() {
    const today = wordOfTheDay();
    const left = useRef<HTMLCanvasElement>(null), right = useRef<HTMLCanvasElement>(null), section = useRef<HTMLElement>(null);
    const [mine, setMine] = useState<Duel | null>(null);
    const [streak] = useState(dailyStreak), [done] = useState(drawnToday);
    useEffect(() => { const latest = myDuels()[0]; if (latest) loadDuel(latest).then(setMine).catch(() => {}); }, []);
    useEffect(() => {
        const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
        let job = 0, start = 0;
        const paint = (part: number) => { if (left.current) paintCanvas(left.current, houseDrawing(today.slug, 'nova'), part * 54_000); if (right.current) paintCanvas(right.current, houseDrawing(today.slug, 'pip'), part * 38_000); };
        const frame = (now: number) => { start ||= now; const at = (now - start) % (LOOP_MS + HOLD_MS); if (at <= LOOP_MS + 60) paint(Math.min(1, at / LOOP_MS)); job = requestAnimationFrame(frame); };
        const seen = new IntersectionObserver(([entry]) => { cancelAnimationFrame(job); start = 0; if (calm) paint(1); else if (entry.isIntersecting) job = requestAnimationFrame(frame); });
        if (section.current) seen.observe(section.current);
        return () => { cancelAnimationFrame(job); seen.disconnect(); };
    }, [today.slug]);
    return (
        <section className="today" ref={section} aria-labelledby="today-title">
            <div className="today-words">
                <h2 id="today-title">Nobody online? Duel a ghost.</h2>
                <p>Draw today’s word against a recorded hand that draws right beside you. Then send the link, and friends can vote or take you on.</p>
                <div className="actions"><Link className="btn btn-main" to={done ? `/solo/${wordAfter(today.slug).slug}` : '/solo'}>Draw {done ? wordAfter(today.slug).word : today.word}</Link><Link className="btn btn-light" to="/judge">Judge a duel</Link></div>
                {(mine || streak > 0) && <p className="today-mine">{mine && <Link className="text-link" to={`/d/${mine.id}`}>Your {mine.word}: {mine.leftVotes} to {mine.rightVotes} against {mine.right.name}</Link>}{streak > 0 && <span>{streak} day{streak === 1 ? '' : 's'} in a row{done ? '' : '. Draw today to keep it'}</span>}</p>}
            </div>
            <div className="today-boards" aria-hidden="true"><canvas ref={left} /><canvas ref={right} /></div>
        </section>
    );
}
