import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { dailyStreak, drawnToday, loadMine, myDuels, nextWord, whatIsNew, wordsDone } from '../solo/api';

const count = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;

/** First-timers get the pitch. Anyone who has drawn before hears what happened since. */
export function HeroNews({ children }: { children: ReactNode }) {
    const [news, setNews] = useState<ReturnType<typeof whatIsNew> | null>(null);
    const [returning] = useState(() => myDuels().length > 0);
    useEffect(() => { if (returning) loadMine().then(record => setNews(whatIsNew(record))).catch(() => {}); }, [returning]);
    if (!returning) return children;
    const streak = dailyStreak(), done = drawnToday(), next = nextWord().word, words = wordsDone();
    return (
        <div className="hero-news">
            {news && news.fights > 0 && <b>While you were away, your ghost {news.fights === 1 ? news.wins ? 'won a duel' : news.losses ? 'lost a duel' : 'drew level in a duel' : `fought ${news.fights} duels: ${news.wins} won, ${news.losses} lost`}.</b>}
            {news?.duel && <Link to={`/d/${news.duel.id}`}>{count(news.votes, 'new vote')} on your {news.duel.word}. See it</Link>}
            <span>{streak > 0 ? `Day ${done ? streak : streak + 1}. ` : ''}{words.length ? `${words.length > 2 ? `${words.length} words` : words.join(' and ')} done. Next up: ${next}.` : `Today’s word is ${next}.`}</span>
        </div>
    );
}
