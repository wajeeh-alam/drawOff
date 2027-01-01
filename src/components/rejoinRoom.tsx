import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

/** Someone who wandered off mid-game sees the way back before anything else. */
export function RejoinRoom({ children }: { children: ReactNode }) {
    const [host, setHost] = useState<string | null>(null);
    useEffect(() => {
        const room = sessionStorage.getItem('drawoff-room');
        if (!room) return;
        fetch(`/api/rooms/${encodeURIComponent(room)}`).then(answer => answer.ok ? answer.json() : Promise.reject(new Error('gone')))
            .then((data: { host: string | null; people: number }) => setHost(data.host ?? 'your friends')).catch(() => sessionStorage.removeItem('drawoff-room'));
    }, []);
    if (host === null) return children;
    return <div className="hero-news"><b>Your room is still open.</b><Link to="/game">Go back to it</Link><span>Your seat is kept for a minute after you leave.</span></div>;
}
