const KEY = 'drawoff-player-key';

/**
 * A random secret that stands in for an account: whoever holds it owns the
 * rating. The server stores only its hash and never shares it with players.
 */
export function getPlayerKey(): string | undefined {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && /^[a-f0-9]{48}$/.test(saved)) return saved;
    const key = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(KEY, key);
    return key;
  } catch {
    return undefined; // Storage is blocked: play works, rounds are unrated.
  }
}
