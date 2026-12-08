import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import compression from 'compression';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { gameManager } from './game/GameManager.js';
import { kafkaProducer } from './events/kafkaProducer.js';
import { dbClient } from './db/dbClient.js';
import crypto from 'crypto';
import { cleanName, cleanAvatar, cleanCode, cleanChat, cleanLang, createRateLimiter } from './utils/validate.js';
import { analytics } from './analytics.js';
import { QUICK_FIRST_START_MS, QUICK_SOLO_START_MS } from './game/Room.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, '../public');

const app = express();
const server = http.createServer(app);

app.disable('x-powered-by');
app.set('trust proxy', 1);

// Basic security headers. Framing is intentionally allowed so the game can be
// embedded on itch.io / web game portals.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

app.use(compression());
app.use(cors({ origin: config.corsOrigin }));
app.use(express.json({ limit: '10kb' }));
app.use(express.static(PUBLIC_DIR, {
  maxAge: config.nodeEnv === 'production' ? '1h' : 0,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  }
}));

const io = new Server(server, {
  cors: { origin: config.corsOrigin, methods: ['GET', 'POST'] },
  pingInterval: 10000,
  pingTimeout: 8000,
  maxHttpBufferSize: 1e4, // 10 KB — game payloads are tiny
  connectionStateRecovery: {
    maxDisconnectionDuration: config.game.reconnectGraceMs,
    skipMiddlewares: true
  }
});
gameManager.setIo(io);

if (config.redis.enabled) {
  try {
    const { default: Redis } = await import('ioredis');
    const { createAdapter } = await import('@socket.io/redis-adapter');
    const pubClient = config.redis.url
      ? new Redis(config.redis.url)
      : new Redis({ host: config.redis.host, port: config.redis.port, password: config.redis.password });
    const subClient = pubClient.duplicate();
    pubClient.on('error', e => console.warn('[Redis] pub error:', e.message));
    subClient.on('error', e => console.warn('[Redis] sub error:', e.message));
    io.adapter(createAdapter(pubClient, subClient));
    console.log('[Scaling] Socket.io Redis Adapter enabled.');
  } catch (err) {
    console.warn('[Scaling] Redis Adapter setup failed, using single-instance adapter:', err.message);
  }
}

// Turn away new connections politely when the instance is saturated
io.use((socket, next) => {
  const memMb = process.memoryUsage().rss / 1048576;
  if (io.engine.clientsCount > config.limits.maxConnections || memMb >= config.limits.maxMemoryMb + 50) {
    const err = new Error('server_busy');
    err.data = { busy: true };
    return next(err);
  }
  next();
});

// ---------- REST ----------
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    uptime: process.uptime(),
    activeRooms: gameManager.rooms.size,
    players: gameManager.getStats().players,
    connections: io.engine.clientsCount,
    memoryMb: Math.round(process.memoryUsage().rss / 1048576),
    atCapacity: Boolean(gameManager.capacityError()),
    timestamp: new Date().toISOString()
  });
});

app.get('/api/stats', (req, res) => {
  res.json(gameManager.getStats());
});

// Private stats dashboard data: /api/admin/stats?key=YOUR_ADMIN_KEY
app.get('/api/admin/stats', (req, res) => {
  const key = String(req.query.key || '');
  const expected = process.env.ADMIN_KEY || '';
  const ok = expected.length >= 16 && key.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(key), Buffer.from(expected));
  if (!ok) return res.status(404).json({ error: 'Not found' });
  res.set('Cache-Control', 'no-store');
  res.json({ live: { ...gameManager.getStats(), connections: io.engine.clientsCount }, ...analytics.summary() });
});

app.get('/api/public-rooms', (req, res) => {
  res.json({ rooms: gameManager.getPublicRooms() });
});

app.get('/api/room/:code', (req, res) => {
  const room = gameManager.getRoom(cleanCode(req.params.code));
  if (!room) return res.status(404).json({ error: 'Room not found' });
  res.json({
    code: room.code,
    state: room.state,
    playerCount: room.players.size,
    isJoinable: room.hasRoomForHuman() && room.state === 'LOBBY'
  });
});

// ---------- Realtime ----------
const pendingRemovals = new Map(); // socketId -> timeout

function reply(cb, payload) {
  if (typeof cb === 'function') cb(payload);
}

function broadcastLeave(result, socketId) {
  if (!result || result.deleted) {
    if (result) console.log(`[Room Cleaned] ${result.room.code} empty and deleted.`);
    return;
  }
  io.to(result.room.code).emit('player_left', {
    playerId: socketId,
    playerName: result.player ? result.player.name : 'An agent',
    room: result.room.serialize()
  });
}

/** Make sure a socket is only ever in one game room. */
function leaveCurrentRoom(socket) {
  const prev = gameManager.findPlayerRoom(socket.id);
  if (!prev) return;
  socket.leave(prev.code);
  broadcastLeave(gameManager.removePlayer(socket.id), socket.id);
}

io.on('connection', (socket) => {
  // Reconnected within the grace window — keep their seat
  if (socket.recovered && pendingRemovals.has(socket.id)) {
    clearTimeout(pendingRemovals.get(socket.id));
    pendingRemovals.delete(socket.id);
  }

  analytics.identify(socket.id, socket.handshake.auth || {});
  analytics.concurrent(io.engine.clientsCount);

  const limitChat = createRateLimiter(5, 4000);
  const limitAction = createRateLimiter(12, 2000);

  /** Wrap a handler so malformed payloads can never crash the process. */
  const on = (event, handler, limiter = limitAction) => {
    socket.on(event, (...args) => {
      const cb = typeof args[args.length - 1] === 'function' ? args.pop() : undefined;
      if (!limiter()) return reply(cb, { success: false, error: 'Slow down, agent!' });
      try {
        const data = args[0] && typeof args[0] === 'object' ? args[0] : {};
        handler(data, cb);
      } catch (err) {
        console.error(`[Socket:${event}]`, err);
        reply(cb, { success: false, error: 'Something went wrong. Please try again.' });
      }
    });
  };

  on('create_room', ({ playerName, avatar, isPublic = true, lang }, cb) => {
    const busy = gameManager.capacityError();
    if (busy) return reply(cb, { success: false, error: busy });
    leaveCurrentRoom(socket);
    const name = cleanName(playerName);
    const room = gameManager.createRoom(socket.id, name, cleanAvatar(avatar), isPublic !== false, { lang: cleanLang(lang) });
    socket.join(room.code);
    console.log(`[Room Created] ${room.code} (${room.isPublic ? 'PUBLIC' : 'PRIVATE'}) by ${name}`);
    reply(cb, { success: true, room: room.serialize(), playerId: socket.id });
  });

  on('quick_match', ({ playerName, avatar, lang }, cb) => {
    leaveCurrentRoom(socket);
    const name = cleanName(playerName);
    const av = cleanAvatar(avatar);
    let room = gameManager.findAvailablePublicRoom();
    const isNew = !room;

    if (isNew) {
      const busy = gameManager.capacityError();
      if (busy) return reply(cb, { success: false, error: busy });
      room = gameManager.createRoom(socket.id, name, av, true, { mode: 'quick', lang: cleanLang(lang) });
      const aloneOnServer = gameManager.getStats().players <= 1;
      room.scheduleAutoStart(aloneOnServer ? QUICK_SOLO_START_MS : QUICK_FIRST_START_MS);
    } else if (!gameManager.joinRoom(room, socket.id, name, av, cleanLang(lang))) {
      return reply(cb, { success: false, error: 'Room filled up. Try again!' });
    }

    socket.join(room.code);
    if (!isNew) {
      socket.to(room.code).emit('player_joined', { player: room.players.get(socket.id), room: room.serialize() });
    }
    reply(cb, { success: true, room: room.serialize(), playerId: socket.id, isNew });
  });

  const startSoloRoom = (mode) => ({ playerName, avatar, lang }, cb) => {
    const busy = gameManager.capacityError();
    if (busy) return reply(cb, { success: false, error: busy });
    leaveCurrentRoom(socket);
    const room = gameManager.createPracticeRoom(socket.id, cleanName(playerName), cleanAvatar(avatar), { mode, lang: cleanLang(lang) });
    socket.join(room.code);
    reply(cb, { success: true, room: room.serialize(), playerId: socket.id });
    // Give the client a moment to render the lobby before the briefing starts
    setTimeout(() => { if (gameManager.getRoom(room.code)) room.startBriefing(); }, 1200);
  };
  on('practice_match', startSoloRoom('practice'));
  on('daily_match', startSoloRoom('daily'));

  on('scan_player', ({ targetId }, cb) => {
    const room = gameManager.findPlayerRoom(socket.id);
    const res = room && typeof targetId === 'string' ? room.scanPlayer(socket.id, targetId) : null;
    reply(cb, { success: Boolean(res) });
  });

  on('track', ({ event }) => {
    if (typeof event === 'string') analytics.event(socket.id, event);
  });

  on('add_bot', (_data, cb) => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room || room.hostId !== socket.id) return reply(cb, { success: false, error: 'Only the host can add bots.' });
    const bot = room.addBot();
    if (!bot) return reply(cb, { success: false, error: 'Room is full.' });
    io.to(room.code).emit('player_joined', { player: bot, room: room.serialize() });
    reply(cb, { success: true });
  });

  on('remove_bots', (_data, cb) => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room || room.hostId !== socket.id) return reply(cb, { success: false });
    room.removeBots();
    io.to(room.code).emit('room_updated', { room: room.serialize() });
    reply(cb, { success: true });
  });

  on('get_public_rooms', (_data, cb) => {
    reply(cb, { success: true, rooms: gameManager.getPublicRooms() });
  });

  on('join_room', ({ roomCode, playerName, avatar, lang }, cb) => {
    const room = gameManager.getRoom(cleanCode(roomCode));
    if (!room) return reply(cb, { success: false, error: 'Room does not exist. Check the code.' });
    if (room.players.has(socket.id)) return reply(cb, { success: true, room: room.serialize(), playerId: socket.id });
    if (room.state !== 'LOBBY') return reply(cb, { success: false, error: 'Match already in progress. Try again in a moment.' });
    if (!room.hasRoomForHuman()) return reply(cb, { success: false, error: `Room is full (max ${config.game.maxPlayers} players).` });

    leaveCurrentRoom(socket);
    const name = cleanName(playerName);
    gameManager.joinRoom(room, socket.id, name, cleanAvatar(avatar), cleanLang(lang));
    socket.join(room.code);

    socket.to(room.code).emit('player_joined', { player: room.players.get(socket.id), room: room.serialize() });
    reply(cb, { success: true, room: room.serialize(), playerId: socket.id });
  });

  on('leave_room', (_data, cb) => {
    leaveCurrentRoom(socket);
    reply(cb, { success: true });
  });

  on('update_settings', (newSettings) => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room || room.hostId !== socket.id) return;
    room.updateSettings(newSettings);
    io.to(room.code).emit('settings_updated', { settings: room.settings, isPublic: room.isPublic });
  });

  on('start_game', (_data, cb) => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room) return reply(cb, { success: false, error: 'Room not found.' });
    if (room.hostId !== socket.id) return reply(cb, { success: false, error: 'Only the host can start.' });
    if (room.players.size < config.game.minPlayers) {
      return reply(cb, { success: false, error: `Need at least ${config.game.minPlayers} agents to start!` });
    }
    reply(cb, { success: room.startBriefing() });
  });

  on('cut_wire', ({ wireColor }) => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (room) room.cutWire(socket.id, wireColor);
  });

  on('send_chat', ({ message, isQuickCallout = false }) => {
    const room = gameManager.findPlayerRoom(socket.id);
    const player = room && room.players.get(socket.id);
    const text = cleanChat(message);
    if (!player || !text) return;
    room.broadcastChat(player, text, Boolean(isQuickCallout));
    room.noteChat(socket.id, text);
  }, limitChat);

  on('request_rematch', () => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room || room.hostId !== socket.id) return;
    if (room.resetToLobby()) analytics.rematch();
  });

  socket.on('disconnect', (reason) => {
    analytics.forget(socket.id);
    if (!gameManager.findPlayerRoom(socket.id)) return;

    // Explicit client/server disconnects are final; network drops get a grace window
    const final = reason === 'client namespace disconnect' || reason === 'server namespace disconnect';
    if (final) {
      broadcastLeave(gameManager.removePlayer(socket.id), socket.id);
      return;
    }
    const t = setTimeout(() => {
      pendingRemovals.delete(socket.id);
      broadcastLeave(gameManager.removePlayer(socket.id), socket.id);
    }, config.game.reconnectGraceMs);
    pendingRemovals.set(socket.id, t);
  });
});

const cleanupTimer = setInterval(() => gameManager.cleanupStaleRooms(), 5 * 60 * 1000);
cleanupTimer.unref();

// ---------- Lifecycle ----------
process.on('unhandledRejection', (err) => console.error('[UnhandledRejection]', err));
process.on('uncaughtException', (err) => console.error('[UncaughtException]', err));

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Shutdown] ${signal} received, closing connections...`);
  io.emit('server_restarting');
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

async function bootstrap() {
  await kafkaProducer.init();
  await dbClient.init();

  server.listen(config.port, () => {
    console.log('=======================================================');
    console.log(`💥 DEFUSE: SABOTEUR SERVER RUNNING ON PORT ${config.port}`);
    console.log(`🌐 Local URL: http://localhost:${config.port}`);
    console.log(`🚀 Mode: ${config.nodeEnv}`);
    console.log('=======================================================');
  });
}

bootstrap().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
