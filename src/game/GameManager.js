import { Room } from './Room.js';

export class GameManager {
  constructor() {
    this.rooms = new Map(); // roomCode -> Room
  }

  generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    // Prevent collision
    if (this.rooms.has(code)) return this.generateRoomCode();
    return code;
  }

  createRoom(hostId, hostName, hostAvatar, isPublic = true) {
    const code = this.generateRoomCode();
    const room = new Room(code, hostId, hostName, hostAvatar, isPublic);
    this.rooms.set(code, room);
    return room;
  }

  findAvailablePublicRoom() {
    for (const room of this.rooms.values()) {
      if (room.isPublic && room.state === 'LOBBY' && room.players.size < 10) {
        return room;
      }
    }
    return null;
  }

  getPublicRooms() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (room.isPublic && room.state === 'LOBBY' && room.players.size < 10) {
        const hostPlayer = room.players.get(room.hostId);
        list.push({
          code: room.code,
          hostName: hostPlayer ? hostPlayer.name : 'Agent',
          hostAvatar: hostPlayer ? hostPlayer.avatar : '👤',
          playerCount: room.players.size,
          maxPlayers: 10,
          roundDuration: room.settings.roundDuration,
          wireCount: room.settings.wireCount
        });
      }
    }
    return list;
  }

  getRoom(code) {
    if (!code) return null;
    return this.rooms.get(code.toUpperCase());
  }

  findPlayerRoom(socketId) {
    for (const room of this.rooms.values()) {
      if (room.players.has(socketId)) {
        return room;
      }
    }
    return null;
  }

  removeRoom(code) {
    this.rooms.delete(code.toUpperCase());
  }

  // Periodic cleanup of stale empty rooms
  cleanupStaleRooms() {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      if (room.players.size === 0 && now - room.createdAt > 10 * 60 * 1000) {
        this.rooms.delete(code);
      }
    }
  }
}

export const gameManager = new GameManager();
