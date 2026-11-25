# 💣 TICK-TICK SABOTAGE

> **A high-stakes, 45-second multiplayer co-op bomb defusal party game with a secret hidden saboteur.**  
> Inspired by the social chaos of *Keep Talking and Nobody Explodes*, *Among Us*, and *Uno*.

---

## 🎮 How the Game Works

1. **Quick Room Join:** Players jump into a game in 1 second using a 4-letter room code (e.g. `KABM`) or a direct invite link (`https://mygame.com/?room=KABM`).
2. **5-Second Secret Briefing:** 
   - **Defusers** receive genuine manual fragments (e.g., *"Never cut Blue"*, *"Cut Green immediately after Red"*).
   - **The Saboteur** secretly receives deceptive intel designed to trick the team into severing the wrong wire.
3. **45 Seconds of Pure Chaos:** 
   - A digital 7-segment clock ticks down with procedural sound and screen shake.
   - Players use voice chat (Discord) or built-in rapid-fire tactical radio callouts to cross-check rules.
   - Any player can sever a wire on the bomb module. Cutting the forbidden wire or the wrong sequence triggers an instant **BOOM!**
4. **Debrief & Scoreboard:**
   - Exposes the Saboteur's identity, the true solution, who cut which wire, and team reputation points.

---

## 🛠️ Architecture & Tech Stack

```
[ Web Browsers / Mobile ]
      │ (WebSockets / HTTP)
      ▼
[ NGINX / Cloudflare Load Balancer ]
      │
      ├──> [ Worker Instance 1 (Node.js + Socket.io) ] ──┐
      ├──> [ Worker Instance 2 (Node.js + Socket.io) ] ──┼──> [ Redis Adapter (Cluster Bus) ]
      └──> [ Worker Instance N (Node.js + Socket.io) ] ──┘
                    │
                    ├──> [ Kafka Event Stream (Telemetry & Analytics) ]
                    └──> [ Database (PostgreSQL / MongoDB Match History) ]
```

* **Frontend:** Zero-build modern ES6 modules, procedural Web Audio API synthesizer (no audio asset loading lag), dynamic HTML5 Canvas spark particles, responsive cyber-industrial tactical theme.
* **Backend:** Node.js, Express, Socket.io, with native Cluster multi-core worker support and `@socket.io/redis-adapter` for horizontal scaling across multiple servers.
* **Integrations Ready:** Pluggable stubs for Redis, Kafka (`kafkajs`), and Database persistence.

---

## 🚀 Quick Start (Local Play)

### 1. Install Dependencies
```bash
npm install
```

### 2. Start the Game Server
```bash
# Standard single-instance mode:
npm start

# Or multi-core cluster load-balanced mode (spins up worker on each CPU core):
npm run cluster

# Or development watch mode:
npm run dev
```

### 3. Open in Browser
Open `http://localhost:3000` in multiple browser tabs or invite friends on your local Wi-Fi / tunnel!

---

## 🔌 Connecting External Systems (Redis, Kafka, Database)

Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

### 1. Redis (Horizontal Multi-Node Load Balancing)
To scale across multiple server nodes behind NGINX or AWS ALB:
```env
REDIS_ENABLED=true
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
# Or full URL:
# REDIS_URL=redis://default:password@my-redis.railway.app:6379
```
When enabled, Socket.io rooms and broadcasts are synchronized across all servers seamlessly.

### 2. Kafka (Telemetry & Analytics)
To stream all match events (`MATCH_BRIEFING`, `WIRE_CUT`, `MATCH_ENDED`) into your analytics pipeline:
```env
KAFKA_ENABLED=true
KAFKA_CLIENT_ID=tick-tick-sabotage
KAFKA_BROKERS=localhost:9092
KAFKA_TOPIC_MATCH_EVENTS=bomb.match.events
```

### 3. Database (PostgreSQL / MongoDB)
To store persistent player profiles, MMR/ratings, and match logs:
```env
DB_ENABLED=true
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/tick_tick_sabotage
```

---

## 📦 How to Publish on itch.io & Monetize

1. **Free Hosting for Backend:** Deploy the Node.js server to **Render**, **Railway**, or **Fly.io**.
2. **itch.io HTML5 Upload:**
   - Package the `public/` directory into a `.zip` file with `index.html` at the root.
   - Point the Socket.io client in `game.js` to your hosted backend URL (e.g. `io('https://your-server.railway.app')`).
   - On itch.io: Upload as **HTML5 Web Game**, check **"This file will be played in the browser"**, and set viewport to `1000 x 700 px`.
3. **Monetization:**
   - **itch.io:** Enable "Pay What You Want" ($0+ with suggested $2 donation).
   - **Web Ads (CrazyGames / Poki):** Integrate rewarded video ads ("Watch an ad to add +15 seconds to the bomb timer").
   - **Steam Conversion:** Add your Steam wishlist button to the victory and game-over screens.
