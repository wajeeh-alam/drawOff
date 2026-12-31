import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { dailyStreak, drawnToday, loadMine, myDuels, whatIsNew } from '../solo/api';
import { wordOfTheDay } from '../solo/words';

const count = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;

/** First-timers get the pitch. Anyone who has drawn before hears what happened since. */
export function HeroNews({ children }: { children: ReactNode }) {
    const [news, setNews] = useState<ReturnType<typeof whatIsNew> | null>(null);
    const [returning] = useState(() => myDuels().length > 0);
    useEffect(() => { if (returning) loadMine().then(record => setNews(whatIsNew(record))).catch(() => {}); }, [returning]);
    if (!returning) return children;
    const streak = dailyStreak(), done = drawnToday(), today = wordOfTheDay().word;
    return (
        <p className="split-pitch hero-news">
            {news && news.fights > 0 && <b>While you were away your ghost fought {count(news.fights, 'duel')} and {news.wins === 0 ? 'lost' : news.wins >= news.fights ? 'won' : `won ${news.wins}`}.</b>}
            {news?.duel && <Link to={`/d/${news.duel.id}`}>{count(news.votes, 'new vote')} on your {news.duel.word}: see it</Link>}
            <span>{streak > 0 ? `Day ${done ? streak : streak + 1}. ` : ''}{done ? `You’ve drawn today’s ${today}. Come back tomorrow for a new word.` : `Today’s word is ${today}.`}</span>
        </p>
    );
}
