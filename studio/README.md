# drawOff Reel Studio

Turns real drawOff rounds into vertical reels (1080×1920, about 20 seconds) for TikTok, Instagram Reels, and YouTube Shorts. It runs on your Mac and posts nothing anywhere: you review every reel, and approved ones land in `studio/out/`.

Each reel opens on both finished drawings with a one-line hook, rewinds, and replays them as a timelapse. Then the AI judge picks, people vote, and the winner's colour takes the screen. When people disagree with the AI, that is the story: "The AI got this one wrong." … "AI overruled." It ends on the link to the game. Nothing is ever written over a drawing.

## Set up

Needs Node.js 24+ and ffmpeg (`brew install ffmpeg`).

```sh
cd studio
npm install
cp .env.example .env      # then fill it in
npm start                 # http://localhost:5180
```

In `studio/.env`:

- `DRAWOFF_URL`: the game server, e.g. `https://drawoff.up.railway.app`.
- `REELS_TOKEN`: a long random string (`openssl rand -hex 24`). Set the **same value** as `REELS_TOKEN` on the game server (Railway variables) and redeploy; until then the server keeps the endpoint switched off.
- `GEMINI_API_KEY`: optional. Ranks your review queue. If you leave it out, a heuristic ranks instead.

The studio syncs on start and every 15 minutes while it runs (`AUTO_SYNC_MINUTES`), or when you press **Sync rounds**. The server only keeps the newest 500 rounds, so sync at least that often.

## Music

Drop `.mp3`, `.m4a`, `.wav`, `.aac`, `.ogg`, or `.flac` files into `studio/music/`. Each new reel gets the least-used track. With no tracks, reels are made without music (they still carry a silent audio track, so TikTok and Instagram let you add a sound in-app).

To choose a track, pick it in the **Music** panel and press Play: the video and the track play together, including the fade-in and fade-out. Move **Start at** to begin the song at its best part. Nothing changes until you press **Save music**, which re-mixes only the audio and takes a second or two. Once you add tracks, **Add music to reels without it** gives every music-less reel one.

Only use music you have the rights to post. For TikTok and Instagram, a trending sound added in their apps often reaches more people than a track baked into the video, so the no-music version is worth trying there.

## Reviewing

The **To review** list is ordered by rank: Gemini looks at both finished drawings and the result and guesses how watchable the clip is. It only sets the order. It can also flag a drawing or name that looks unsafe to post (⚑), but moderation is yours.

- **Approve (A)** copies the final video to `studio/out/` with a dated file name. **Reject (X)** hides it. ↑/↓ or J/K move through the list; Space plays.
- **Hook text** is the line on the first frame. Left empty, it is written from the result (`lib/story.mjs`). Gemini suggests another; **Use Gemini's hook** fills it in. **Show player names** off replaces names with "Artist 1/2". Both need **Re-render** (about 10 seconds).
- **Caption** is Gemini's suggestion. Edit it, then copy it.
- Tick **TikTok / YouTube Shorts / Instagram Reels** as you post; fully posted reels move to the **Posted** tab.

## Trying it locally

With the game server running locally (`npm run dev` at the repo root, with `REELS_TOKEN` in `server/.env`), play a scripted round with three bots, then sync:

```sh
npm run demo-round -- http://localhost:5174
```

Or press **Add a sample round** in an empty studio.

## Files

- `data/` holds the synced rounds, renders, and `state.json` (reviews, music, posting). Delete it to start over.
- `out/` holds approved reels.
- `npm test` checks replay, rendering, and music mixing.
