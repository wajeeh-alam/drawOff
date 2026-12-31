export type SiteStats = { visits: number; activeUsers: number; totalPlaytimeSeconds: number };

const KEY = 'drawoff-stats-session-id';
const HEARTBEAT_MS = 30_000;

let stats: SiteStats | null = null;
let latestRequest = 0;
const listeners = new Set<() => void>();

export const getSiteStats = () => stats;
export function subscribeSiteStats(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// getRandomValues, unlike randomUUID, also works over plain http on a LAN.
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

function loadSessionId(): string {
  try {
    const id = sessionStorage.getItem(KEY) ?? newId();
    sessionStorage.setItem(KEY, id);
    return id;
  } catch {
    return newId(); // Storage is blocked: a refresh counts as a new visit.
  }
}

/** Count this tab on every page, but only while it is visible. */
export function trackSession(): () => void {
  const sessionId = loadSessionId();
  let active = false;

  const post = (path: string) => fetch(`/api/stats/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
    keepalive: true, // Lets the final request finish after the tab closes.
  });
  const beat = async () => {
    const request = ++latestRequest;
    try {
      const response = await post('heartbeat');
      if (!response.ok) throw new Error(String(response.status));
      const next = await response.json() as SiteStats;
      if (request !== latestRequest) return; // A newer reply is on its way.
      stats = next;
      listeners.forEach(listener => listener());
    } catch (error) {
      console.error('Stats update failed:', error); // Keep the last good numbers.
    }
  };
  const start = () => { if (!active) { active = true; void beat(); } };
  const stop = () => { if (active) { active = false; post('session/end').catch(() => {}); } };
  const onVisibility = () => { if (document.visibilityState === 'visible') start(); else stop(); };

  const timer = window.setInterval(() => { if (active) void beat(); }, HEARTBEAT_MS);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pageshow', onVisibility);
  window.addEventListener('pagehide', stop);
  onVisibility();

  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pageshow', onVisibility);
    window.removeEventListener('pagehide', stop);
  };
}
