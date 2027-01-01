import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { dailyStreak, drawnToday, loadMine, myDuels, nextWord, whatIsNew, wordsDone } from '../solo/api';

const count = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;

/** First-timers get the pitch. Anyone who has drawn before hears what happened since. */
export function HeroNews({ children }: { children: ReactNode }) {
    const [news, setNews] = useState<(ReturnType<typeof whatIsNew> & { latest: { id: string; rival: string } | null }) | null>(null);
    const [returning] = useState(() => myDuels().length > 0);
    useEffect(() => { if (returning) loadMine().then(record => setNews({ ...whatIsNew(record), latest: record.ghost.latest })).catch(() => {}); }, [returning]);
    if (!returning) return children;
    const streak = dailyStreak(), done = drawnToday(), next = nextWord().word, words = wordsDone();
    return (
        <div className="hero-news">
            {news && news.fights > 0 && <b>While you were away, your ghost {news.fights === 1 ? `${news.wins ? 'beat' : news.losses ? 'lost to' : 'tied with'} ${news.latest?.rival ?? 'a stranger'}` : `fought ${news.fights} duels: ${news.wins} won, ${news.losses} lost`}.</b>}
            {news && news.fights > 0 && news.latest && <Link to={`/d/${news.latest.id}`}>See how {news.latest.rival} did it</Link>}
            {news?.duel && <Link to={`/d/${news.duel.id}`}>{count(news.votes, 'new vote')} on your {news.duel.word}. See it</Link>}
            <span>{streak > 0 ? `Day ${done ? streak : streak + 1}. ` : ''}{words.length ? `${words.length > 2 ? `${words.length} words` : words.join(' and ')} done. Next up: ${next}.` : `Today’s word is ${next}.`}</span>
        </div>
    );
}
