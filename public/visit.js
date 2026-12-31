// Tells the server which channel brought this browser here. Loaded by the game
// and by duel.html. The key matches src/utils/playerKey.ts.
(() => {
  const GAP = 30 * 60_000;
  const query = new URLSearchParams(location.search);
  const landing = {
    ref: query.get('ref') || query.get('utm_source') || '',
    campaign: query.get('c') || query.get('utm_campaign') || '',
    path: location.pathname,
    // Only the referring site, never the full address.
    referrer: '',
  };
  try {
    const from = new URL(document.referrer);
    if (from.host !== location.host) landing.referrer = `${from.protocol}//${from.host}`;
  } catch { /* No referrer. */ }

  let sentAt = 0;
  function send() {
    if (document.visibilityState !== 'visible' || Date.now() - sentAt < GAP) return;
    let playerKey;
    try {
      playerKey = localStorage.getItem('drawoff-player-key');
      if (!/^[a-f0-9]{48}$/.test(playerKey ?? '')) {
        playerKey = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
        localStorage.setItem('drawoff-player-key', playerKey);
      }
    } catch { return; } // Storage is blocked, so this browser cannot be recognised later.
    sentAt = Date.now();
    fetch('/api/visit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...landing, playerKey }),
      keepalive: true,
    }).catch(() => { sentAt = 0; });
  }
  send();
  // Phones keep tabs open for days, so coming back is often not a page load.
  document.addEventListener('visibilitychange', send);
})();
