# 💣 DEFUSE: SABOTEUR

> **A 45-second multiplayer co-op bomb defusal party game with a secret saboteur.**
> 2–10 players · free in the browser · no download, no sign-up.

**▶ [Play free on itch.io](https://jateen1906-ship-it.itch.io/defuse-saboteur)** · [Play full-screen](https://defuse-saboteur.onrender.com) · [Game Jolt](https://gamejolt.com/games/defuse-saboteur/1123861) · [Trailer](https://vimeo.com/1250889112)

![Gameplay](public/promo/gameplay.gif)

---

## 🎮 How to Play

1. **Join a squad** with Quick Play, the public room browser, or a 4-character room code / invite link (`?room=KABM`).
2. **Secret briefing (6s).**
   - **Defusers** each receive part of the real bomb manual. Together, the squad always holds the full solution.
   - **The Saboteur** receives a convincing fake rule (and knows which wire is rigged).
3. **Defuse (30–60s).** Talk it out over voice or the in-game radio, then cut wires in the right order. A forbidden wire or a wrong order means **BOOM**.
4. **Debrief.** The saboteur is revealed, along with the true solution, the cut history and the leaderboard.

---

## 🚀 Run Locally

```bash
npm install
npm start          # http://localhost:3000
npm run dev        # auto-restart on changes
npm test           # unit tests + full end-to-end match over real sockets
```

Open several browser tabs to play against yourself.

---

## 🌍 Deploy the Server

Any host that supports Node.js + WebSockets works (Render, Railway, Fly.io). The repo includes a `Dockerfile` and `Procfile`.

| Env var | Default | Notes |
|---|---|---|
| `PORT` | `3000` | Set automatically by most hosts |
| `NODE_ENV` | `development` | Use `production` in deployment |
| `CORS_ORIGIN` | `*` | Lock to your domains if you want, e.g. `https://yourname.itch.io` plus the itch.io HTML host |
| `RECONNECT_GRACE_MS` | `20000` | How long a dropped player keeps their seat |

> **Free tier note:** free instances sleep when idle. The first visitor after a sleep sees "Waking up the server" for up to ~30s. The client handles this automatically.

Run **one instance**. Rooms live in memory, so `npm run cluster` / multiple instances need sticky sessions **and** `REDIS_ENABLED=true`.

---

## 🕹️ Publish on itch.io

**Option A: embed your deployed site (simplest).**
Create an HTML project and upload a zip containing a single `index.html`:
```html
<!doctype html><html><body style="margin:0;background:#0c0c0c">
<iframe src="https://YOUR-SERVER-URL" style="border:0;width:100vw;height:100vh" allow="clipboard-write; autoplay"></iframe>
</body></html>
```

**Option B: upload the client files.**
1. In `public/js/config.js`, set `window.SERVER_URL = "https://YOUR-SERVER-URL"` and (optionally) `window.SHARE_URL = "https://yourname.itch.io/defuse-saboteur"` so invite links point at your itch page.
2. Zip the **contents** of `public/` (with `index.html` at the zip root).
3. On itch.io choose *HTML*, tick **"This file will be played in the browser"**, and turn on **Mobile friendly** and **Fullscreen button**. A viewport of `960 × 720` works well.

All asset paths are relative, socket.io falls back to a CDN copy when needed, and storage/clipboard calls are sandbox-safe, so the game runs inside itch.io's iframe.

---

## 🛠️ Tech

- **Client:** plain ES modules (no build step), Web Audio synthesized SFX, canvas particles, server-synced 60fps countdown, reduced-motion support.
- **Server:** Node.js, Express and Socket.io, with server-authoritative timer and rules, input sanitization, per-socket rate limits, reconnect grace window and graceful shutdown.
- **Optional:** Redis adapter, Kafka match events, DB hook (`src/db/dbClient.js`).
