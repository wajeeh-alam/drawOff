import { useEffect, useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { loadDuel } from '../solo/api';
import { shareCard } from '../solo/card';
import { strokesOf } from '../solo/paint';
import { SOLO_WORDS, type Duel } from '../solo/words';
import { play } from '../utils/sound';
import { DuelBoards } from './duelBoards';
import { GameBar } from './gameBar';

const people = (count: number) => `${count} vote${count === 1 ? '' : 's'}`;

/** What your drawing became: the AI's verdict at once, and people's votes as they arrive. */
export function DuelResult({ duel: first, notice, onLeave, onAgain }: { duel: Duel; notice?: string; onLeave: (event: MouseEvent) => void; onAgain: (slug: string) => void }) {
    const [duel, setDuel] = useState(first);
    const [copied, setCopied] = useState('');
    const { ai, leftVotes, rightVotes } = duel;
    const left = leftVotes + (ai && ai.left > ai.right ? 1 : 0), right = rightVotes + (ai && ai.right > ai.left ? 1 : 0);
    const winner = left === right ? ai && ai.left !== ai.right ? ai.left > ai.right ? 'left' : 'right' : null : left > right ? 'left' : 'right';
    const rival = duel.right.name;
    useEffect(() => { play(winner === 'left' ? 'win' : winner === 'right' ? 'lose' : 'verdict'); }, [winner]);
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
    const next = SOLO_WORDS[(SOLO_WORDS.findIndex(entry => entry.slug === duel.slug) + 1) % SOLO_WORDS.length];
    const title = winner === 'left' ? `You beat ${rival}!` : winner === 'right' ? `${rival} wins this one.` : left ? 'Dead even.' : 'Now people decide.';
    const card = () => void shareCard({ word: duel.word, winner, left: { name: duel.left.name, strokes: strokesOf(duel.left, duel.slug), note: ai ? `AI judge: ${ai.left}` : people(leftVotes) }, right: { name: rival, strokes: strokesOf(duel.right, duel.slug), note: ai ? `AI judge: ${ai.right}` : people(rightVotes) } });
    return (
        <main className="game solo phase-results" data-winner={winner ?? undefined}>
            <GameBar title={title} onLeave={onLeave} leaveLabel="Home" note={notice ?? (leftVotes + rightVotes > 0 ? `${people(leftVotes)} for you, ${rightVotes} for ${rival}. Still counting.` : 'Send the link. Friends vote on it, or draw against your hand.')} />
            <div className="result-actions">
                <button className="btn btn-main" onClick={() => void invite()}>{copied || 'Challenge a friend'}</button>
                <button className="btn btn-soft" onClick={card}>Save the picture</button>
                <button className="btn btn-soft" onClick={() => onAgain(next.slug)}>Next word: {next.word}</button>
                <Link className="text-link" to="/judge">Judge other duels</Link>
            </div>
            <DuelBoards duel={duel} winner={winner} heading={side => <><h2>{duel[side].name}{side === 'left' && <small>You</small>}</h2><b className="board-votes" aria-label={people(side === 'left' ? leftVotes : rightVotes)}>{side === 'left' ? leftVotes : rightVotes}</b></>}>
                {side => ai && <div className="board-verdict"><p><strong>{ai[side]}</strong><span>AI score</span></p><p>{(side === 'left' ? ai.leftReason : ai.rightReason) ?? ''}</p></div>}
            </DuelBoards>
        </main>
    );
}
