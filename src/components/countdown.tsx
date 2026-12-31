import { useEffect, useState } from 'react';
import { play } from '../utils/sound';

/** The word lands first, then three beats, then the canvas opens. */
export function Countdown({ word, startsAt, lead = 'Both of you draw' }: { word: string; startsAt: number; lead?: string }) {
    const [left, setLeft] = useState(() => Math.ceil((startsAt - Date.now()) / 1000));
    useEffect(() => {
        const timer = window.setInterval(() => setLeft(Math.ceil((startsAt - Date.now()) / 1000)), 60);
        return () => window.clearInterval(timer);
    }, [startsAt]);
    useEffect(() => { if (left > 0 && left <= 3) play('tick'); }, [left]);
    if (left <= 0) return null;
    return <div className="countdown" role="status"><p>{lead}</p><strong>{word}</strong><b key={left} aria-hidden="true">{Math.min(3, left)}</b></div>;
}
