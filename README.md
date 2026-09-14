# drawOff

A small multiplayer drawing game: two artists get the same prompt, draw for 60 seconds, then judges have 15 seconds to vote. Live human tallies and an optional Gemini vision judge determine the winner. Results show for eight seconds before another round can start. A host starts once both artists and at least one judge are connected.

## Run locally

Use Node.js 24 or newer.

```sh
npm install
npm --prefix server install
npm run dev
```

Open http://localhost:5173. Statistics use a local SQLite file by default; Turso credentials in `server/.env` are optional. Pick a display name, then create a room and share its copied URL or complete room code. Use separate browser tabs or devices for artists and judges. The room host starts each round once both artists and a judge are connected.

Copy `server/.env.example` to `server/.env` and add `GEMINI_API_KEY` to enable AI judging. Without a valid key, human voting still works and the results explain that AI feedback was unavailable. `npm --prefix server run check:gemini` verifies the configured model and key.

For phones on the same Wi-Fi, open `http://YOUR_COMPUTER_LAN_IP:5173`. Vite proxies HTTP and Socket.IO to the game server, so phones never connect to their own localhost. Allow port 5173 through your local firewall if needed. For remote friends, host the frontend and proxy `/socket.io` (including WebSocket upgrades) and `/api` to the server; configure `CORS_ORIGIN` for that origin. This repository does not deploy hosting automatically.

## Controls and reconnects

Use a mouse, pen, or finger. Brush, eraser, colour, width, undo, and redo are available in the toolbar; right-click also erases. Each completed stroke is sent to the server. Both canvases use a 1000 × 750 coordinate space and a fixed 4:3 aspect ratio, independent of screen size or pixel density. Mobile layouts place your canvas first.

Refresh or reconnect within 60 seconds to recover your seat, drawing history, phase, prompt, deadline, vote, and results. Identity and the last room are stored per browser tab. Choosing **Find a match** deliberately starts a fresh matchmaking attempt; refreshing an existing room URL retains its reconnect path. Choosing Home or Cancel intentionally leaves the room immediately. Drawing is disabled while disconnected, and unfinished strokes are discarded. After the grace period the seat can be reused. Rooms are in memory and are lost when the server restarts; run one server instance for this milestone.

While artists draw, peers receive throttled, bounded delta previews. Previews are not saved as drawing history; the completed stroke remains the authoritative canvas state.

## Deployment

drawOff deploys as one always-on Node service. The Express process serves the built Vite frontend, `/api/stats/*`, and Socket.IO from the same origin.

```sh
npm install && npm --prefix server install
npm run build:all
npm --prefix server start
```

Use Node.js 24 or newer. Configure `GEMINI_API_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and `CORS_ORIGIN` on the host. Optional variables are `SCORING_MODEL`, `DEBUG_SCORING`, `PORT`, and the round-duration overrides documented in `server/.env.example`.

Run exactly one always-on server instance for now. Room, reconnect, and round state is held in memory; multiple instances need shared room storage plus a Socket.IO adapter, and sleeping instances drop active games.

## Checks

```sh
npm run build
npm run build:all
npm --prefix server run typecheck
npm run lint
npm test
```

The multiplayer tests start isolated servers on process-specific local ports with in-memory statistics databases and shortened test-only timers. They check lobby roster/host readiness, room visibility, intentional leave, bounded live previews, role enforcement, round transitions, reconnects, promotions, live vote tallies, AI snapshot/fallback behavior, and replay. Canvas checks cover coordinate scaling, clipping, single-point strokes, eraser reset, and reversible room-code formatting.

Manual device check: join the same room on a phone and desktop, draw and erase near all four corners, rotate the phone, refresh mid-round, and verify both canvases agree. Add a third client to vote, then start another round.
