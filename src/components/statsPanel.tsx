import { useSyncExternalStore } from "react";
import { getSiteStats, subscribeSiteStats } from "../utils/siteStats";

function formatPlaytime(seconds: number): string {
    if (seconds < 60) return `${Math.floor(seconds)}s`;
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function StatsPanel() {
    const stats = useSyncExternalStore(subscribeSiteStats, getSiteStats);

    // Numbers that only say "nobody is here" help no one.
    const rows = stats ? [
        ['Here now', stats.activeUsers, stats.activeUsers.toLocaleString(), 2],
        ['Visits', stats.visits, stats.visits.toLocaleString(), 10],
        ['Time played', stats.totalPlaytimeSeconds, formatPlaytime(stats.totalPlaytimeSeconds), 600],
    ].filter(([, value, , least]) => value >= least) : [];
    if (!rows.length) return null;
    return (
        <section className="stats-panel" aria-labelledby="stats-title">
            <h3 id="stats-title">Live stats</h3>
            <dl>{rows.map(([label, , text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
        </section>
    );
}
