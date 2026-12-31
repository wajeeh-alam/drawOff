// Pulls finished rounds from the game server's /api/reels/rounds.

const PAGE = 50;

export function syncSource() {
  const url = (process.env.DRAWOFF_URL || 'http://localhost:5174').replace(/\/+$/, '');
  return { url, configured: (process.env.REELS_TOKEN ?? '').length >= 16 };
}

/** Every round created after `after` (ms), oldest first. */
export async function fetchRounds(after) {
  const { url, configured } = syncSource();
  if (!configured) throw new Error('Set REELS_TOKEN (16+ characters) in studio/.env, matching the game server.');
  const rounds = [];
  let cursor = after;
  for (;;) {
    const response = await fetch(`${url}/api/reels/rounds?after=${cursor}&limit=${PAGE}`, {
      headers: { authorization: `Bearer ${process.env.REELS_TOKEN}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401) throw new Error('The game server rejected REELS_TOKEN.');
    if (response.status === 404) throw new Error(`${url} has no reels endpoint. Deploy this branch and set REELS_TOKEN there.`);
    if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
    const page = (await response.json()).rounds ?? [];
    rounds.push(...page);
    if (page.length < PAGE) return rounds;
    cursor = page[page.length - 1].createdAt;
  }
}
