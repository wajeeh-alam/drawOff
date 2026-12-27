import { useEffect, useState } from 'react';

type Row = { rank: number; displayName: string; rating: number; wins: number; losses: number };

export function Leaderboard() {
    const [rows, setRows] = useState<Row[] | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const request = new AbortController();
        fetch('/api/leaderboard', { signal: request.signal })
            .then(response => response.ok ? response.json() : Promise.reject(new Error(String(response.status))))
            .then((data: { players?: Row[] }) => setRows(data.players ?? []))
            .catch(() => { if (!request.signal.aborted) setFailed(true); });
        return () => request.abort();
    }, []);

    return (
        <section className="leaderboard" aria-labelledby="leaderboard-title">
            <h2 id="leaderboard-title">Top rated</h2>
            {failed ? <p>The leaderboard didn’t load. Refresh to try again.</p>
                : !rows ? <p>Loading…</p>
                : rows.length === 0 ? <p>No one is ranked yet. Play three public rounds to take first place.</p>
                : <ol>{rows.map(row => <li key={row.rank}><span className="leaderboard-name">{row.displayName}</span><span className="leaderboard-record">{row.wins}–{row.losses}</span><strong>{row.rating}</strong></li>)}</ol>}
        </section>
    );
}
