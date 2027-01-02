# drawOff

A small multiplayer drawing game: two artists get the same prompt, draw for 60 seconds, then judges have 15 seconds to vote. Live human tallies and an optional Gemini vision judge determine the winner. The AI is one vote; if that only makes it a tie, the judges' choice stands. It decides when judges are split or nobody votes. It marks likeness, craft and spark from 0 to 10 and compares both drawings in one request. When a model's free allowance runs out, the next small model takes over, so about 60 rounds a minute cost nothing. Results show for 16 seconds, or until the host starts the next round. A host starts once both artists are connected. With `GEMINI_API_KEY` set, two players are enough: the AI judges alone and the voting phase is skipped. Without it, at least one human judge is needed.

## Run locally

Use Node.js 24 or newer.

```sh
npm install
npm --prefix server install
npm run dev
```

Open http://localhost:5173. Statistics use a local SQLite file by default; Turso credentials in `server/.env` are optional. Pick a display name, then create a room and share its copied URL or complete room code. Use separate browser tabs or devices for artists and judges. The room host starts each round once both artists are connected, plus a judge if AI judging is off.

Copy `server/.env.example` to `server/.env` and add `GEMINI_API_KEY` to enable AI judging. Without a valid key, human voting still works and the results explain that AI feedback was unavailable. `npm --prefix server run check:gemini` verifies the configured model and key.

For phones on the same Wi-Fi, open `http://YOUR_COMPUTER_LAN_IP:5173`. Vite proxies HTTP and Socket.IO to the game server, so phones never connect to their own localhost. Allow port 5173 through your local firewall if needed. For remote friends, host the frontend and proxy `/socket.io` (including WebSocket upgrades) and `/api` to the server; configure `CORS_ORIGIN` for that origin. The hosted game is described under Deployment.

If a Gemini request fails, the AI abstains instead of scoring that drawing 0. A round with no votes and no AI verdict has no winner and is not rated.

## Controls and reconnects

Use a mouse, pen, or finger. Brush, eraser, colour, width, undo, and redo are available in the toolbar; right-click also erases. Each completed stroke is sent to the server. Both canvases use a 1000 × 750 coordinate space and a fixed 4:3 aspect ratio, independent of screen size or pixel density. Mobile layouts place your canvas first.

Refresh or reconnect within 60 seconds to recover your seat, phase, prompt, deadline, vote, and results. An artist who drops out mid-round keeps their seat and drawing for 20 seconds (`ARTIST_HOLD_MS`); after that the round is cancelled for everyone. Leaving on purpose cancels it at once, after a warning. Identity and the last room are stored per browser tab. Choosing **Find a match** deliberately starts a fresh matchmaking attempt; refreshing an existing room URL retains its reconnect path. Choosing Home or Cancel intentionally leaves the room immediately. Drawing is disabled while disconnected, and unfinished strokes are discarded. After the grace period the seat can be reused. Rooms are in memory and are lost when the server restarts; run one server instance for this milestone.

While artists draw, peers receive throttled, bounded delta previews. Previews are not saved as drawing history; the completed stroke remains the authoritative canvas state.

## Ghost duels

`/solo` is a round for one person: today's word, 60 seconds, and a recorded opponent drawing next to you stroke by stroke. The finished pair is a duel with its own link (`/d/<id>`). Whoever opens it can vote, or draw against that recording. `/judge` deals out duels one after another.

- Opponents are recent drawings of the same word by other visitors, or the house artists Nova and Pip, who have drawn every word in `src/solo/words.ts` (`src/solo/house.ts`).
- With `GEMINI_API_KEY` set, the AI scores both drawings at once. That costs one model request per duel, capped at `SOLO_AI_DAILY_LIMIT` duels a day (default 500). Without it, people's votes decide.
- Drawings are public and unmoderated. Two reports from different visitors hide one everywhere; set `hidden = 1` in `solo_drawings` to remove one by hand. The newest 2,000 duels are kept.
- Players without a name get one ("Bold Ferret") and can sign properly on the result. A returning visitor sees new votes, and how often their ghost was fought and won while they were away.
- Ghost duels never change ratings.

## Sound

All music and effects are synthesised in `src/utils/sound.ts`, so there are no audio files. Nothing plays before the first click or key press, and the speaker button is remembered.

## Ratings

Public matchmaking rounds are rated with Elo. Private rooms never are.

- Everyone starts at 1000. K is 40 for the first 10 rated rounds, then 24. Ratings cannot fall below 100.
- **Find a match** prefers rooms whose average rating is within 200 points, fullest first, and falls back to any open room.
- Leaving while drawing ends the round without a rating. If the other artist has drawn something, they are shown the result as its winner. Leaving once voting opens is a loss, because the live tally already shows who is behind.
- Rounds with no votes and no AI verdict, rounds where an artist left the canvas blank, and rounds where both artists share a browser are not rated.
- Public rooms start by themselves 10 seconds after they are ready (`AUTO_START_MS`), unless an artist drew nothing last time.
- The leaderboard (`GET /api/leaderboard`) lists the top 10 players with at least three rated rounds.

There are no accounts. Each browser keeps a random key in local storage and the server stores only its SHA-256 hash, so clearing site data starts a new rating. That also means a determined player can reset or farm a rating; real accounts are needed before ratings carry any stakes.

The home page plays one sample round as you scroll: `src/home/splitScene.ts` runs the stage, `src/home/bunnies.ts` holds the two drawings as brush strokes, and `public/og.png` is a still of its first screen.

`/duel.html` is the scroll page that explains a round. It is plain HTML in `public/`, outside the React app.

## Channels

`/channels.html` shows, for each channel, how many people visited, played a round, and came back. Set `ADMIN_KEY` (16 characters or more) on the server and enter it on that page.

- Tag every link you post: `https://drawoff.up.railway.app/?ref=tiktok&c=clip-12`. `ref` is the channel and `c` is an optional campaign, such as one clip. `utm_source` and `utm_campaign` work too. The page has a link maker.
- Untagged visits fall back to `invite` for a shared room link, then the referring site, then `direct`. Apps often hide the referrer, so untagged posts mostly land in `direct`.
- A visitor keeps the first channel that brought them. `unknown` means the visit request was blocked but the person played.
- A visitor is one browser. Someone who opens a link inside an app and later returns in Safari counts as two people, so return numbers are a minimum.
- The server stores the hashed player key, channel, campaign, and times. It stores no IP addresses or full referrer URLs.

`plays` keeps the round id and role of everyone who drew or voted. For rated rounds the id equals `rated_matches.match_id`.

## Reels

Every finished round is saved for the reel studio: each stroke, undo, redo, and judge vote with its timing, the prompt, the names, and the votes and AI verdicts. Rounds where nobody drew are skipped, and only the newest 500 are kept (`REEL_CAPTURE_LIMIT`). Set `REEL_CAPTURE=off` to stop capturing.

The studio in `studio/` runs on your own machine, not on the game server. It pulls rounds through `GET /api/reels/rounds`, which stays disabled until the server has a `REELS_TOKEN` of at least 16 characters. It replays each round as a 1080×1920 timelapse with the vote and the AI judge's verdict. Gemini ranks the review queue, and you preview music, approve, or reject each reel. See [studio/README.md](studio/README.md).

## Deployment

The live game is https://drawoff.up.railway.app. Railway deploys every push to `main`; the build command, start command, health check, and variables are set on the Railway service, not in this repository. A deploy restarts the server and ends games in progress. `vercel.json` redirects the old Vercel address there, because Vercel only served the frontend.

After a deploy, play one unrated round against it (about 80 seconds):

```sh
node tests/live.mjs https://drawoff.up.railway.app
```

drawOff deploys as one always-on Node service. The Express process serves the built Vite frontend, `/api/stats/*`, and Socket.IO from the same origin.

```sh
npm install && npm --prefix server install
npm run build:all
npm --prefix server start
```

Use Node.js 24 or newer. Configure `GEMINI_API_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and `CORS_ORIGIN` on the host. Set `ADMIN_KEY` to open the channel report and `REELS_TOKEN` for the reel studio. Optional variables are `SCORING_MODEL`, `DEBUG_SCORING`, `PORT`, and the round-duration overrides documented in `server/.env.example`.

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
