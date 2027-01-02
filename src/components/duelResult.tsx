import { useEffect, useState, type FormEvent, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { loadDuel, nextWord, signDuel } from '../solo/api';
import { shareCard } from '../solo/card';
import { strokesOf } from '../solo/paint';
import { decide, explain } from '../solo/verdict';
import type { Duel } from '../solo/words';
import { cleanName, isValidName, saveName } from '../utils/playerName';
import { play } from '../utils/sound';
import { useReveal } from '../utils/useReveal';
import { AiVerdict } from './aiVerdict';
import { DuelBoards } from './duelBoards';
import { GameBar } from './gameBar';

const REVEAL_MS = 4_200;
interface Props { duel: Duel; /** Straight from the round, so the result is still a surprise. */ fresh?: boolean; unsigned?: boolean; notice?: string; onLeave: (event: MouseEvent) => void; onAgain: (slug: string) => void }

/** What your drawing became: a build-up, the AI's verdict, and people's votes as they arrive. */
export function DuelResult({ duel: first, fresh = false, unsigned = false, notice, onLeave, onAgain }: Props) {
    const [duel, setDuel] = useState(first);
    const [copied, setCopied] = useState('');
    const [signed, setSigned] = useState(!unsigned);
    const [name, setName] = useState('');
    const [problem, setProblem] = useState('');
    const revealed = useReveal(fresh ? REVEAL_MS : 1, first.id);
    const { ai } = duel, people = { left: duel.leftVotes, right: duel.rightVotes }, votes = people.left + people.right;
    const verdict = decide({ people, ai }), over = revealed >= 1, winner = over ? verdict : null;
    const rival = duel.right.name;
    useEffect(() => { if (fresh) play('verdict'); }, [fresh]);
    useEffect(() => { if (over) play(verdict === 'left' ? 'win' : verdict === 'right' ? 'lose' : 'tie'); }, [over, verdict]);
    useEffect(() => {
        const timer = window.setInterval(() => { if (!document.hidden) loadDuel(first.id).then(setDuel).catch(() => {}); }, 6_000);
        return () => window.clearInterval(timer);
    }, [first.id]);
    const link = `${location.origin}/d/${duel.id}`;
    const invite = async () => {
        const text = `I drew ${duel.word} against ${rival}. Who did it better?`;
        if (matchMedia('(pointer: coarse)').matches && navigator.share) { try { await navigator.share({ title: 'drawOff', text, url: link }); } catch { /* closed the sheet */ } return; }
        try { await navigator.clipboard.writeText(link); setCopied('Link copied'); play('copy'); setTimeout(() => setCopied(''), 2200); } catch { setCopied(link); }
    };
    const sign = (event: FormEvent) => {
        event.preventDefault();
        const chosen = cleanName(name);
        if (!isValidName(chosen) || /^you$/i.test(chosen)) { setProblem('Use 2 to 24 characters.'); return; }
        signDuel(duel.id, chosen).then(() => { saveName(chosen); setDuel(old => ({ ...old, left: { ...old.left, name: chosen } })); setSigned(true); play('copy'); }).catch((failure: Error) => setProblem(failure.message));
    };
    const [next] = useState(nextWord);
    const title = !over ? revealed < .55 ? 'Pens down. Let’s see them.' : 'And the winner is…' : winner === 'left' ? `You beat ${rival}!` : winner === 'right' ? `${rival} wins this one.` : votes || ai ? 'Dead even.' : 'Now people decide.';
    const note = notice ?? (!over ? undefined : votes || ai ? explain({ people, ai, names: { left: 'you', right: rival } }) : 'Send the link. Friends vote on it, or draw against your hand.');
    const card = () => void shareCard({ word: duel.word, winner: verdict, left: { name: duel.left.name, strokes: strokesOf(duel.left, duel.slug), note: ai ? `AI judge: ${ai.left}` : undefined }, right: { name: rival, strokes: strokesOf(duel.right, duel.slug), note: ai ? `AI judge: ${ai.right}` : undefined } });
    return (
        <main className="game solo phase-results" data-winner={winner ?? undefined}>
            <GameBar title={title} onLeave={onLeave} leaveLabel="Home" note={note} />
            <div className={`result-actions${over ? '' : ' is-waiting'}`} inert={!over}>
                <button className="btn btn-main" onClick={() => void invite()}>{copied || 'Challenge a friend'}</button>
                <button className="btn btn-main" onClick={() => onAgain(next.slug)}>Next: {next.word}</button>
                <button className="btn btn-soft" onClick={card}>Save the picture</button>
                                <Link className="text-link" to="/judge">Judge other duels</Link>
            </div>
            {over && !signed && <form className="sign-form" onSubmit={sign} noValidate>
                    <label htmlFor="sign">Signed “{duel.left.name}”. Use your own name?</label>
                    <input id="sign" value={name} maxLength={24} autoComplete="nickname" placeholder="Your name" aria-invalid={problem ? true : undefined} onChange={event => { setName(event.target.value); setProblem(''); }} />
                    <button className="btn btn-soft" type="submit">Sign it</button>
                    {problem && <p className="is-error" role="alert">{problem}</p>}
                </form>}
            <DuelBoards duel={duel} at={fresh ? Math.min(1, revealed / .55) : undefined} winner={winner} heading={side => <><h2>{duel[side].name}{side === 'left' && <small>You</small>}</h2>{over && votes > 0 && <b className="board-votes">{people[side]}<small>{people[side] === 1 ? 'vote' : 'votes'}</small></b>}</>}>
                {side => ai && <div className="board-verdict"><AiVerdict score={ai[side]} at={Math.max(0, (revealed - .55) / .45)} over={over} comment={side === 'left' ? ai.leftReason : ai.rightReason} marks={side === 'left' ? ai.leftMarks : ai.rightMarks} /></div>}
            </DuelBoards>
        </main>
    );
}
