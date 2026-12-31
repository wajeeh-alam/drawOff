import { useSyncExternalStore } from "react";
import { getSiteStats, subscribeSiteStats } from "../utils/siteStats";

function formatPlaytime(seconds: number): string {
    if (seconds < 60) return `${Math.floor(seconds)}s`;
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function StatsPanel() {
    const stats = useSyncExternalStore(subscribeSiteStats, getSiteStats);

    return (
        <section className="stats-panel" aria-labelledby="stats-title">
            <h3 id="stats-title">Live stats</h3>
            <dl>
                <div><dt>Here now</dt><dd>{stats?.activeUsers.toLocaleString() ?? "–"}</dd></div>
                <div><dt>Visits</dt><dd>{stats?.visits.toLocaleString() ?? "–"}</dd></div>
                <div><dt>Time played</dt><dd>{stats ? formatPlaytime(stats.totalPlaytimeSeconds) : "–"}</dd></div>
            </dl>
        </section>
    );
}
