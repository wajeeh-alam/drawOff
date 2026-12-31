# Free growth channels: how to use each one

Researched December 2026. Platform rules change, so re-check each link before you rely on it.

Nothing here should run before the game is ready (below). A spike of new players who find empty rooms is worse than no spike: they leave and don't come back, and a portal or a Hacker News thread rarely gives you a second chance.

## "Ready" means

- [ ] **Someone arriving alone can play within a minute.** Today a round needs two artists *and* a judge. Add the two-player mode where the AI is the only judge (phase 1, item 1 in `PLAYABILITY_AND_SCALE.md`), or a mode where you draw against a recorded opponent.
- [ ] **Reels capture is deployed** (this branch, plus `REELS_TOKEN` on Railway) and you have approved at least 10 reels in the studio.
- [ ] **You can see where players come from:** tagged links (`?ref=tiktok`, etc.) and visit → first round → came back, per channel.
- [ ] **A deploy doesn't kill a spike:** deploys restart the server and end every game. Avoid deploying while a launch post is live.
- [ ] **Phone check:** play a full round on iOS Safari and Android Chrome from a cold link.

## Channels

| Channel | Effort | Can it be automated? |
|---|---|---|
| Short videos (TikTok, Reels, Shorts) | ~10 min/day once the studio runs | Partly. See below |
| Web game portals (CrazyGames, Poki, itch.io) | 1–3 days of integration each | No: application forms and human review |
| Hacker News, Reddit, Product Hunt | 1–2 hours per post, plus replying | No. Must be you |
| Streamers | Outreach messages; one new game mode | No |
| Discord Activity | A few days of integration | No (later) |

### 1. Short videos

The reel studio makes the videos, and you post them from one account per platform. Post every day for the first month; what you learn from the first 30 posts is worth more than automating them.

- **TikTok / Instagram:** post the no-music version sometimes and add a trending sound in the app. Trending sounds often get more reach than baked-in music.
- **Caption:** prompt + question ("Who won?"), with the game link in your bio. Put `?ref=tiktok` (and so on) on each bio link so you can tell the platforms apart.
- **Reply to comments with a challenge:** "Draw it better: drawoff.up.railway.app".

Automating the posting:

- **Instagram:** the API can publish Reels to your own professional account. With only your own account, Meta says Standard Access is enough, without App Review ([Meta: Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/), [App Review](https://developers.facebook.com/docs/instagram-platform/app-review)). The video must be at a public URL, so the studio would need to upload each approved reel somewhere public first.
- **YouTube Shorts:** uploads use the free Data API. Google's docs disagree on whether uploads from unverified projects are forced to private until an audit ([videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert)). Test one upload before relying on it.
- **TikTok:** API posts from an app that hasn't passed TikTok's audit are private-only ([TikTok: Direct Post](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post), [guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines)). Apply for the audit once you're posting regularly; until then, post by hand.

If you want automated posting, add a "Publish" button per platform to the studio. It should only post reels you approved.

### 2. Web game portals

Portals have their own audiences, and a featured game can get a lot of free traffic. Each one wants its own SDK inside the game.

- **CrazyGames** ([requirements](https://docs.crazygames.com/requirements/intro/), [SDK v3](https://docs.crazygames.com/sdk/html5-v3/intro)): submit a web build, the SDK, a description and instructions, a cover, and a trailer through the developer portal. A first QA check is followed by a full launch decided on quality and performance. The reels make a ready trailer. Their docs don't cover multiplayer games that use their own server, so ask them before integrating.
- **Poki** ([requirements](https://sdk.poki.com/requirements), [quality guidelines](https://sdk.poki.com/poki-quality-guidelines)): the developer portal is in closed beta, so apply first. Poki wants web exclusivity, its ad SDK, and written consent for outside services (your game server counts). Pick Poki **or** a portal that wants exclusivity, not both. Try CrazyGames first.
- **itch.io:** a free page you can make the same day. Upload the build or link to the hosted game. Tag it `multiplayer`, `drawing`, `party-game`, and `browser`.

### 3. Hacker News, Reddit, Product Hunt

Post these yourself, from your own accounts, in your own words. Bots and ghost-written launch posts break these communities' rules and get removed or banned.

- **Show HN** ([rules](https://news.ycombinator.com/showhn.html)): it must be something people can try right away, with no sign-up wall (drawOff has none, which helps). The title starts with "Show HN:", and you must not ask anyone to upvote. The interesting technical story here is the AI judge and the realtime canvas sync. Post on a weekday morning US time, and stay to answer comments for a few hours.
- **Reddit:** r/WebGames, r/playmygame, r/IndieGaming, r/InternetIsBeautiful, r/drawing (only if their rules allow game posts). Read each subreddit's sidebar rules first. Several require posting history in the community before you share your own work. Lead with a reel or GIF, not a link.
- **Product Hunt:** one launch day. Line up friends to *try* the game that day (not to upvote), so the rooms have people in them.

Draft for you to rewrite in your own voice:

> **Show HN: drawOff – two strangers draw the same prompt for 60s; humans and an AI judge it**
> I built a small multiplayer drawing game. Two artists get the same prompt and 60 seconds; judges vote live, and a Gemini vision model scores both drawings and explains why. No sign-up. Realtime strokes go over Socket.IO with a fixed 1000×750 coordinate space so phones and desktops agree…

### 4. Streamers

Drawing games do well on stream because chat gets to take part. To make drawOff stream-friendly, build a **"chat judges" mode**: a streamer's viewers vote from a link, so a single stream fills every judge seat. With that mode, message 20–30 small streamers (50–500 viewers) who play party or drawing games:

> Hey! I made a free browser drawing game where two players get the same prompt for 60 seconds and your chat votes on the winner (plus an AI judge roasts both drawings). Would you try it on stream? Happy to set up a private room for you and your chat.

### 5. Discord Activity

Discord can run a web game inside voice channels ([Embedded App SDK](https://docs.discord.com/developers/developer-tools/embedded-app-sdk)). That suits friend groups, but it needs Discord sign-in and a few days of work. Do it after the portals.

## Order

1. Meet the "Ready" checklist.
2. Start daily reels (week 1 onward). Make the itch.io page.
3. Submit to CrazyGames once the first reels show what people respond to.
4. Show HN, then Reddit, spaced a few days apart, each on a day you can watch the server.
5. Streamer outreach once the chat-judges mode exists.
