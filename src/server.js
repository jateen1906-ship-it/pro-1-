import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { gameManager } from './game/GameManager.js';
import { kafkaProducer } from './events/kafkaProducer.js';
import { dbClient } from './db/dbClient.js';
import Redis from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);

// Middlewares
app.use(cors({ origin: config.corsOrigin }));
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// Socket.io initialization
const io = new Server(server, {
  cors: {
    origin: config.corsOrigin,
    methods: ['GET', 'POST']
  },
  pingInterval: 10000,
  pingTimeout: 5000
});

// Configure Redis adapter for horizontal scaling if enabled
if (config.redis.enabled) {
  try {
    const pubClient = config.redis.url ? new Redis(config.redis.url) : new Redis({
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password
    });
    const subClient = pubClient.duplicate();

    io.adapter(createAdapter(pubClient, subClient));
    console.log('[Scaling] Socket.io Redis Adapter enabled across worker instances.');
  } catch (err) {
    console.warn('[Scaling] Redis Adapter setup failed. Falling back to single-instance adapter:', err.message);
  }
}

// REST Endpoints
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'healthy',
    uptime: process.uptime(),
    activeRooms: gameManager.rooms.size,
    timestamp: new Date().toISOString()
  });
});

app.get('/api/stats', (req, res) => {
  let totalPlayers = 0;
  for (const r of gameManager.rooms.values()) {
    totalPlayers += r.players.size;
  }
  res.json({
    rooms: gameManager.rooms.size,
    players: totalPlayers,
    recentMatches: dbClient.getRecentMatches(5)
  });
});

app.get('/api/public-rooms', (req, res) => {
  res.json({ rooms: gameManager.getPublicRooms() });
});

app.get('/api/room/:code', (req, res) => {
  const room = gameManager.getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  res.json({
    code: room.code,
    state: room.state,
    playerCount: room.players.size,
    isJoinable: room.players.size < 10 && room.state === 'LOBBY'
  });
});

// Real-Time Socket Connection Handling
io.on('connection', (socket) => {
  // 1. Create Room (Public or Private)
  socket.on('create_room', ({ playerName, avatar, isPublic = true }, callback) => {
    try {
      const room = gameManager.createRoom(socket.id, playerName, avatar, isPublic);
      socket.join(room.code);

      console.log(`[Room Created] Code: ${room.code} (${isPublic ? 'PUBLIC' : 'PRIVATE'}) by ${playerName} (${socket.id})`);
      if (typeof callback === 'function') {
        callback({ success: true, room: room.serialize(), playerId: socket.id });
      }
    } catch (err) {
      if (typeof callback === 'function') callback({ success: false, error: err.message });
    }
  });

  // 1b. Quick Match (Matchmaking with Random Online Players in Public Rooms)
  socket.on('quick_match', ({ playerName, avatar }, callback) => {
    try {
      let room = gameManager.findAvailablePublicRoom();
      let isNew = false;
      if (!room) {
        // No open public room available -> automatically create a new public room as host
        room = gameManager.createRoom(socket.id, playerName, avatar, true);
        isNew = true;
      } else {
        room.addPlayer(socket.id, playerName, avatar, false);
      }

      socket.join(room.code);
      if (!isNew) {
        socket.to(room.code).emit('player_joined', {
          player: room.players.get(socket.id),
          room: room.serialize()
        });
      }

      console.log(`[Quick Match] ${playerName} -> Room ${room.code} (isHost: ${isNew})`);
      if (typeof callback === 'function') {
        callback({ success: true, room: room.serialize(), playerId: socket.id, isNew });
      }
    } catch (err) {
      if (typeof callback === 'function') callback({ success: false, error: err.message });
    }
  });

  // 1c. Get Public Rooms List
  socket.on('get_public_rooms', (callback) => {
    try {
      const rooms = gameManager.getPublicRooms();
      if (typeof callback === 'function') callback({ success: true, rooms });
    } catch (err) {
      if (typeof callback === 'function') callback({ success: false, error: err.message });
    }
  });

  // 2. Join Room
  socket.on('join_room', ({ roomCode, playerName, avatar }, callback) => {
    try {
      const room = gameManager.getRoom(roomCode);
      if (!room) {
        return callback && callback({ success: false, error: 'Room does not exist.' });
      }
      if (room.state !== 'LOBBY') {
        return callback && callback({ success: false, error: 'Match is already in progress.' });
      }
      if (room.players.size >= 10) {
        return callback && callback({ success: false, error: 'Room is full (max 10 players).' });
      }

      room.addPlayer(socket.id, playerName, avatar, false);
      socket.join(room.code);

      // Notify others in room
      socket.to(room.code).emit('player_joined', {
        player: room.players.get(socket.id),
        room: room.serialize()
      });

      console.log(`[Player Joined] ${playerName} joined Room ${room.code}`);
      if (typeof callback === 'function') {
        callback({ success: true, room: room.serialize(), playerId: socket.id });
      }
    } catch (err) {
      if (typeof callback === 'function') callback({ success: false, error: err.message });
    }
  });

  // 2b. Leave Room (explicit Back to Home action)
  socket.on('leave_room', () => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (room) {
      const leavingPlayer = room.players.get(socket.id);
      room.removePlayer(socket.id);
      socket.leave(room.code);

      if (room.players.size === 0) {
        gameManager.removeRoom(room.code);
        console.log(`[Room Cleaned] Room ${room.code} empty and deleted.`);
      } else {
        io.to(room.code).emit('player_left', {
          playerId: socket.id,
          playerName: leavingPlayer ? leavingPlayer.name : 'Unknown',
          room: room.serialize()
        });
      }
    }
  });

  // 3. Update Settings (Host only)
  socket.on('update_settings', (newSettings) => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room || room.hostId !== socket.id) return;
    room.updateSettings(newSettings);
    io.to(room.code).emit('settings_updated', { settings: room.settings });
  });

  // 4. Start Briefing / Game (Host only)
  socket.on('start_game', (data, callback) => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room) return callback && callback({ success: false, error: 'Room not found' });
    if (room.hostId !== socket.id) return callback && callback({ success: false, error: 'Only the host can start.' });
    if (room.players.size < 2) return callback && callback({ success: false, error: 'Need at least 2 players to start!' });

    const started = room.startBriefing(io);
    if (callback) callback({ success: started });
  });

  // 5. Wire Cut Action
  socket.on('cut_wire', ({ wireColor }) => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room || room.state !== 'PLAYING') return;
    room.cutWire(socket.id, wireColor, io);
  });

  // 6. In-Game Chat / Quick Callouts
  socket.on('send_chat', ({ message, isQuickCallout = false }) => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (!player) return;

    const chatMsg = {
      senderId: socket.id,
      senderName: player.name,
      senderAvatar: player.avatar,
      message: message.substring(0, 100), // security sanitize
      isQuickCallout,
      timestamp: Date.now()
    };

    io.to(room.code).emit('new_chat', chatMsg);
  });

  // 7. Request Rematch (Back to Lobby)
  socket.on('request_rematch', () => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (!room || room.hostId !== socket.id) return;
    room.resetToLobby(io);
  });

  // 8. Disconnect
  socket.on('disconnect', () => {
    const room = gameManager.findPlayerRoom(socket.id);
    if (room) {
      const leavingPlayer = room.players.get(socket.id);
      room.removePlayer(socket.id);

      if (room.players.size === 0) {
        gameManager.removeRoom(room.code);
        console.log(`[Room Cleaned] Room ${room.code} empty and deleted.`);
      } else {
        io.to(room.code).emit('player_left', {
          playerId: socket.id,
          playerName: leavingPlayer ? leavingPlayer.name : 'Unknown',
          room: room.serialize()
        });
      }
    }
  });
});

// Periodic stale room cleanup (every 5 mins)
setInterval(() => gameManager.cleanupStaleRooms(), 5 * 60 * 1000);

// Initialize external services and start server
async function bootstrap() {
  await kafkaProducer.init();
  await dbClient.init();

  server.listen(config.port, () => {
    console.log(`=======================================================`);
    console.log(`💥 DEFUSE: SABOTEUR SERVER RUNNING ON PORT ${config.port}`);
    console.log(`🌐 Local URL: http://localhost:${config.port}`);
    console.log(`🚀 Mode: ${config.nodeEnv}`);
    console.log(`=======================================================`);
  });
}

bootstrap().catch(err => {
  console.error('Failed to start server:', err);
});
