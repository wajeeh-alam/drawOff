import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { DuelBoards } from '../components/duelBoards';
import { DuelResult } from '../components/duelResult';
import { NoticePage } from '../components/noticePage';
import { GameBar } from '../components/gameBar';
import { loadDuel, myDuels, nextDuel, reportDrawing, voteDuel } from '../solo/api';
import type { Duel } from '../solo/words';
import { playVote } from '../utils/sound';

type Side = 'left' | 'right';

/** One duel to judge. Press a side, and see whether other people agree. */
function JudgeDuel({ duel, notice, challenge = false, onLeave, onNext }: { duel: Duel; notice?: string; challenge?: boolean; onLeave: (event: MouseEvent) => void; onNext: () => void }) {
    const [votes, setVotes] = useState({ left: duel.leftVotes, right: duel.rightVotes });
    const [pick, setPick] = useState<Side | null>(duel.vote ?? null);
    const [reported, setReported] = useState(false);
    const [error, setError] = useState('');
    const vote = useCallback((side: Side) => {
        if (pick) return;
        setPick(side); playVote(side); setError('');
        setVotes(old => ({ ...old, [side]: old[side] + 1 }));
        voteDuel(duel.id, side).then(now => setVotes({ left: now.leftVotes, right: now.rightVotes })).catch((problem: Error) => { setPick(null); setVotes({ left: duel.leftVotes, right: duel.rightVotes }); setError(problem.message); });
    }, [duel, pick]);
    useEffect(() => {
        const keys = (event: KeyboardEvent) => {
            if (event.key === 'ArrowLeft') vote('left'); else if (event.key === 'ArrowRight') vote('right');
        };
        window.addEventListener('keydown', keys);
        return () => window.removeEventListener('keydown', keys);
    }, [vote]);
    const total = votes.left + votes.right, agree = pick ? votes[pick] / Math.max(1, total) : 0;
    const winner = pick && votes.left !== votes.right ? votes.left > votes.right ? 'left' : 'right' : null;
    const title = !pick ? `${duel.word}: who did it better?` : total === 1 ? 'You’re the first to judge this.' : agree > .5 ? `${Math.round(agree * 100)}% agree with you.` : agree === .5 ? 'It’s split right down the middle.' : `Only ${Math.round(agree * 100)}% agree with you.`;
    const target = duel.left.house ? duel.right : duel.left;
    return (
        <main className="game solo judging" data-winner={winner ?? undefined}>
            <GameBar title={title} note={error || notice || (pick ? `${votes.left} to ${votes.right} so far.` : challenge ? `Press the one you like more. Then take on ${target.name} yourself.` : 'Press the drawing you like more.')} problem={Boolean(error)} onLeave={onLeave} leaveLabel="Home" />
            {pick && <div className="result-actions"><Link className={`btn ${challenge ? 'btn-main' : 'btn-soft'}`} style={{ order: challenge ? 0 : 1 }} to={`/solo/${duel.slug}?ghost=${target.id}`}>Draw against {target.name}</Link><button className={`btn ${challenge ? 'btn-soft' : 'btn-main'}`} onClick={onNext}>Next duel</button></div>}
            <DuelBoards duel={duel} winner={winner} share={pick && total ? votes.left / total : undefined} onPick={pick ? undefined : vote}
                heading={side => <><h2>{duel[side].name}</h2>{pick ? <b className="board-votes">{votes[side]}</b> : !duel[side].house && <button className="btn-report" disabled={reported} onClick={() => { setReported(true); void reportDrawing(duel.id, side).catch(() => setReported(false)); }}>{reported ? 'Reported' : 'Report'}</button>}</>}>
                {side => (!pick || pick === side) && <button className="btn btn-vote" disabled={Boolean(pick)} aria-pressed={pick === side} onClick={() => vote(side)}>{pick === side ? 'Your pick' : `${duel[side].name} did it better`}</button>}
            </DuelBoards>
        </main>
    );
}

/** An endless stack of duels. */
export function JudgeStream({ first, notice, onLeave }: { first?: Duel; notice?: string; onLeave: (event: MouseEvent) => void }) {
    const [duel, setDuel] = useState<Duel | null | undefined>(first);
    const [error, setError] = useState('');
    const seen = useRef<string[]>(first ? [first.id] : []);
    const load = useCallback(() => {
        nextDuel(seen.current).then(found => { if (found) seen.current.push(found.id); setDuel(found); setError(''); }).catch((problem: Error) => setError(problem.message));
    }, []);
    useEffect(() => { if (!first) load(); }, [first, load]);
    if (duel) return <JudgeDuel key={duel.id} duel={duel} challenge={duel.id === first?.id && !duel.left.house} notice={notice} onLeave={onLeave} onNext={load} />;
    return <NoticePage>{error ? <><h1>That didn’t load.</h1><p className="lede">{error}</p><button className="btn btn-main" onClick={load}>Try again</button></>
        : duel === null ? <><h1>You’ve judged them all.</h1><p className="lede">Now give someone else something to judge.</p><Link className="btn btn-main" to="/solo">Draw today’s word</Link><Link className="text-link" to="/">Home</Link></>
        : <h1>Finding a duel…</h1>}</NoticePage>;
}

export default function Judge() {
    const navigate = useNavigate();
    useEffect(() => { document.title = 'Judge a duel · drawOff'; }, []);
    return <JudgeStream onLeave={event => { event.preventDefault(); navigate('/'); }} />;
}

/** A shared link: the artist sees their result, everyone else gets a vote. */
export function SharedDuel() {
    const { duelId = '' } = useParams();
    const navigate = useNavigate();
    const [duel, setDuel] = useState<Duel | null | undefined>();
    useEffect(() => {
        let stop = false;
        loadDuel(duelId).then(found => { if (!stop) { setDuel(found); document.title = `${found.left.name} vs ${found.right.name}: ${found.word} · drawOff`; } }).catch(() => { if (!stop) setDuel(null); });
        return () => { stop = true; };
    }, [duelId]);
    const home = (event: MouseEvent) => { event.preventDefault(); navigate('/'); };
    if (duel === undefined) return <NoticePage><h1>Opening the duel…</h1></NoticePage>;
    if (duel === null) return <NoticePage><h1>This duel is gone.</h1><p className="lede">The link may be mistyped, or the drawing was removed.</p><Link className="btn btn-main" to="/solo">Draw today’s word</Link><Link className="text-link" to="/">Home</Link></NoticePage>;
    return myDuels().includes(duel.id) ? <DuelResult duel={duel} onLeave={home} onAgain={slug => navigate(`/solo/${slug}`)} /> : <JudgeStream first={duel} onLeave={home} />;
}
