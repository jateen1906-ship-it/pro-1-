import crypto from 'crypto';
import { Room } from './Room.js';
import { config } from '../config.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class GameManager {
  constructor(io = null) {
    this.io = io;
    this.rooms = new Map();       // roomCode -> Room
    this.playerRooms = new Map(); // socketId -> roomCode (O(1) lookup)
  }

  setIo(io) {
    this.io = io;
    for (const room of this.rooms.values()) room.io = io;
  }

  generateRoomCode() {
    for (let attempt = 0; attempt < 1000; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Server is at capacity. Please try again shortly.');
  }

  createRoom(hostId, hostName, hostAvatar, isPublic = true, opts = {}) {
    const code = this.generateRoomCode();
    const room = new Room(this.io, code, hostId, hostName, hostAvatar, isPublic, opts);
    this.rooms.set(code, room);
    this.playerRooms.set(hostId, code);
    return room;
  }

  joinRoom(room, socketId, name, avatar, lang = 'en') {
    const ok = room.addPlayer(socketId, name, avatar, false, false, lang);
    if (ok) this.playerRooms.set(socketId, room.code);
    return ok;
  }

  findAvailablePublicRoom() {
    // Prefer the fullest open room so random players actually get matched together
    let best = null;
    for (const room of this.rooms.values()) {
      if (room.isPublic && room.mode !== 'practice' && room.mode !== 'daily' && room.state === 'LOBBY' && room.hasRoomForHuman()) {
        if (!best || room.humanCount() > best.humanCount()) best = room;
      }
    }
    return best;
  }

  getPublicRooms() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (room.isPublic && room.state === 'LOBBY' && room.hasRoomForHuman()) {
        const hostPlayer = room.players.get(room.hostId);
        list.push({
          code: room.code,
          hostName: hostPlayer ? hostPlayer.name : 'Agent',
          hostAvatar: hostPlayer ? hostPlayer.avatar : '👤',
          playerCount: room.humanCount(),
          botCount: room.botCount(),
          maxPlayers: config.game.maxPlayers,
          roundDuration: room.settings.roundDuration,
          wireCount: room.settings.wireCount
        });
      }
    }
    return list.sort((a, b) => b.playerCount - a.playerCount).slice(0, 50);
  }

  /** Solo practice: private room with 3 bots that starts straight away. */
  createPracticeRoom(hostId, hostName, hostAvatar, opts = {}) {
    const room = this.createRoom(hostId, hostName, hostAvatar, false, { mode: 'practice', ...opts });
    room.addBot();
    room.addBot();
    room.addBot();
    return room;
  }

  getRoom(code) {
    if (typeof code !== 'string' || !code) return null;
    return this.rooms.get(code.toUpperCase()) || null;
  }

  findPlayerRoom(socketId) {
    const code = this.playerRooms.get(socketId);
    return code ? this.rooms.get(code) || null : null;
  }

  /**
   * Remove a player from whatever room they are in.
   * Returns { room, player, deleted } or null.
   */
  removePlayer(socketId) {
    const room = this.findPlayerRoom(socketId);
    this.playerRooms.delete(socketId);
    if (!room) return null;

    const player = room.players.get(socketId);
    room.removePlayer(socketId);

    if (room.humanCount() === 0) {
      this.removeRoom(room.code);
      return { room, player, deleted: true };
    }
    return { room, player, deleted: false };
  }

  removeRoom(code) {
    const room = this.rooms.get(code);
    if (!room) return;
    for (const id of room.players.keys()) this.playerRooms.delete(id);
    room.destroy();
    this.rooms.delete(code);
  }

  /** Returns an error message if the server is too busy for a new room, else null. */
  capacityError() {
    const memMb = process.memoryUsage().rss / 1048576;
    if (this.rooms.size >= config.limits.maxRooms || memMb >= config.limits.maxMemoryMb) {
      return 'Servers are packed right now! Please try again in a minute. 🔥';
    }
    return null;
  }

  getStats() {
    let players = 0;
    for (const r of this.rooms.values()) players += r.humanCount();
    return { rooms: this.rooms.size, players };
  }

  // Periodic cleanup of empty or abandoned rooms
  cleanupStaleRooms() {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      const idle = now - room.lastActivity;
      if (room.humanCount() === 0 || idle > 2 * 60 * 60 * 1000) {
        this.removeRoom(code);
      }
    }
  }
}

export const gameManager = new GameManager();
