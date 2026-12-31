import { useSyncExternalStore } from "react";
import { getSiteStats, subscribeSiteStats } from "../utils/siteStats";

function formatPlaytime(seconds: number): string {
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function StatsPanel() {
    const stats = useSyncExternalStore(subscribeSiteStats, getSiteStats);

    return (
        <div className="h-40 w-48 rounded-lg border border-[#4b5688] bg-[#222748] p-3 text-left text-white">
            <h4 className="mb-3 text-center text-sm font-bold">Live Stats</h4>
            <div className="space-y-2 text-xs text-gray-200">
                <p className="flex justify-between"><span>Visits</span><span className="font-semibold text-white">{stats?.visits ?? "–"}</span></p>
                <p className="flex justify-between"><span>Active now</span><span className="font-semibold text-white">{stats?.activeUsers ?? "–"}</span></p>
                <p className="flex justify-between"><span>Playtime</span><span className="font-semibold text-white">{stats ? formatPlaytime(stats.totalPlaytimeSeconds) : "–"}</span></p>
            </div>
        </div>
    );
}
