# drawOff playability, scale, and growth plan

This plan assumes the first meaningful target is roughly 10,000 monthly active players and 1,000 peak concurrent connections. Do not build multi-region infrastructure before the product can repeatedly fill rooms and retain players.

## Product scorecard

Instrument these events before broad promotion: landing viewed, name saved, matchmaking requested, room joined, room ready, round started, drawing submitted, vote cast, result shown, next round started, invite copied, and room left.

Use one north-star metric: **completed multiplayer rounds per weekly active player**. Track the supporting funnel:

- visitor → room joined
- room joined → first round completed
- first result → second round started
- invite copied → invitee joined
- day-1 and day-7 returning players
- disconnects, abandoned rooms, AI failures, and AI cost per completed round

Initial targets: 70% of joined players complete a first round, 40% start another round, fewer than 2% of active rounds end because of a server or connection error, and at least 0.3 successful invite joins per host.

## Phase 1: make every room easy to play

Goal: a small closed beta can reliably finish matches on phones and desktops.

1. Remove the three-person cold-start problem. Support a two-player room where AI is the judge, while keeping human judges optional. Today a room requires two artists plus a connected judge.
2. Add a match structure: best-of-three or a configurable round count, ready state, final standings, rematch, and an obvious leave action. The current loop rotates artists indefinitely.
3. Preserve completed work through the result. An artist disconnect during voting or AI scoring should not cancel a round whose drawing deadline has already passed.
4. Add AFK handling: ready timeout, drawing inactivity signal, judge timeout, and host transfer messaging.
5. Run browser-level tests with Playwright for two artists and one judge, including refresh, phone viewport, touch drawing, reconnect, and a failed AI request. Keep the existing socket protocol tests.
6. Add basic user-generated-content safety before public rooms: report, block/mute, display-name moderation, room-code abuse limits, and a short retention policy for any stored drawing image.
7. Improve result delight: side-by-side reveal, clear human-versus-AI contribution, shareable result card, one-tap rematch, and one-tap invite.

Exit criteria: 30 real test groups complete three rounds; first-round completion is at least 70%; no known round-stalling bug; the core flow passes on current iOS Safari, Android Chrome, and desktop Chrome/Safari.

## Phase 2: launch safely on one server

Goal: prove retention and the viral loop before changing the architecture.

1. Deploy one always-on instance using the existing single-origin build. Add `/health/live` and `/health/ready`, graceful shutdown, and deploy draining so active sockets are not cut without warning.
2. Add production observability: structured logs, error tracking, active rooms/connections, event-loop lag, heap use, socket message rate, reconnect rate, round duration, scoring latency/error rate, and AI spend.
3. Load-test the actual protocol with generated rooms, strokes, reconnects, voting, and scoring. Test at 2× expected peak and record CPU, memory per room, outbound bandwidth, and p95 event latency.
4. Reduce image cost before traffic grows. Export a bounded 512–768 px JPEG/WebP instead of a full device-pixel-ratio PNG, cap encoded payloads well below 5 MB, and consider rendering authoritative strokes on the server. Do not keep large base64 strings in room memory longer than scoring requires.
5. Put AI calls behind a bounded concurrency queue with per-request timeout, per-day spend cap, circuit breaker, and a human-vote-only fallback. Record model and prompt versions with results so scoring changes can be evaluated.
6. Add privacy-safe analytics and experiments. Avoid collecting raw drawings by default; if examples are retained for quality review, require consent and automatic deletion.

Exit criteria: the system sustains the target single-node load for 30 minutes at 2× headroom, p95 realtime event latency stays below 150 ms, p95 join time stays below 2 seconds, and AI cost has a defined ceiling per 1,000 completed rounds.

## Phase 3: scale horizontally

Goal: multiple app instances can serve the same room correctly.

The current `rooms`, socket membership, reconnect reservations, and timers live in one Node process. Adding instances without changing this would split players and produce duplicate or lost transitions.

1. Add the Socket.IO Redis adapter so broadcasts and membership work across instances. Sticky sessions are a useful migration aid, not the source of truth.
2. Move room state, player identity, vote idempotency, rotation queues, and deadlines to Redis or another low-latency shared store. Use atomic scripts/transactions for admission, voting, and phase transitions.
3. Replace local `setTimeout` transitions with persisted deadlines and idempotent jobs in a durable queue. Any worker must be able to resume a round after a process restart.
4. Store match history, moderation records, and account/profile data in a durable database. Keep high-frequency strokes ephemeral unless replay is a product requirement.
5. Upload scoring images directly to short-lived object storage with signed URLs, then enqueue AI scoring by reference. Delete objects automatically after the retention window.
6. Add autoscaling based on connections, event-loop lag, and queue depth; use connection draining during deploys. Load-test node loss and duplicate job delivery, not only steady traffic.
7. Add region affinity only after one region is healthy. Encode or resolve a room's home region so every participant joins the same region; do not attempt active-active room writes first.

Exit criteria: a room survives an app-node restart, duplicate phase jobs are harmless, reconnect works across nodes, and the platform passes a 1,000-concurrent-connection test with one node deliberately terminated.

## Growth loop

The core loop should be **play → reveal → share/rematch → invitee joins**.

1. Acquisition: start with Discord communities, campus groups, drawing creators, and streamers where synchronous group play already happens. Give each campaign attributable room links.
2. Activation: let an invitee land directly in a room, choose a name in one step, see who is waiting, and understand their role immediately. Optimize time-to-first-stroke rather than homepage engagement.
3. Virality: generate a privacy-safe share card or short replay after results; make invite links work well in Messages, Discord, and social previews; measure successful joins, not copy clicks.
4. Retention: add daily prompts, private party presets, lightweight profiles/streaks, and recurring group challenges only after the three-round loop retains users.
5. Community: featured prompts, creator-hosted rooms, tournaments, and safe galleries can create content supply. Moderation and reporting must launch with any public gallery.
6. Monetization: delay until retention is visible. Low-friction options are cosmetic brushes/canvases, private-room packs, creator events, or a subscription that expands party controls. Never make judging accuracy pay-to-win.

Review the scorecard weekly. Ship the smallest experiment that changes one funnel step, keep a holdout when possible, and remove features that add latency or room friction without improving completed rounds or retention.

## Recommended next six tickets

1. Analytics event schema and funnel dashboard.
2. Two-player AI-judge mode with a no-key/human-only fallback.
3. Best-of-three match end, final standings, and rematch.
4. Playwright three-client mobile/reconnect suite.
5. Compressed scoring snapshots plus AI concurrency/spend limits.
6. Production health checks, graceful shutdown, and a 300-connection protocol load test.
