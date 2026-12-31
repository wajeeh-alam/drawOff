import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { dailyStreak, drawnToday, loadMine, myDuels, whatIsNew } from '../solo/api';
import { wordAfter, wordOfTheDay } from '../solo/words';

const count = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;

/** First-timers get the pitch. Anyone who has drawn before hears what happened since. */
export function HeroNews({ children }: { children: ReactNode }) {
    const [news, setNews] = useState<ReturnType<typeof whatIsNew> | null>(null);
    const [returning] = useState(() => myDuels().length > 0);
    useEffect(() => { if (returning) loadMine().then(record => setNews(whatIsNew(record))).catch(() => {}); }, [returning]);
    if (!returning) return children;
    const streak = dailyStreak(), done = drawnToday(), today = wordOfTheDay();
    return (
        <div className="hero-news">
            {news && news.fights > 0 && <b>While you were away, your ghost {news.fights === 1 ? news.wins ? 'won a duel' : news.losses ? 'lost a duel' : 'drew level in a duel' : `fought ${news.fights} duels: ${news.wins} won, ${news.losses} lost`}.</b>}
            {news?.duel && <Link to={`/d/${news.duel.id}`}>{count(news.votes, 'new vote')} on your {news.duel.word}. See it</Link>}
            <span>{streak > 0 ? `Day ${done ? streak : streak + 1}. ` : ''}{done ? `${today.word} is done. Next up: ${wordAfter(today.slug).word}.` : `Today’s word is ${today.word}.`}</span>
        </div>
    );
}
