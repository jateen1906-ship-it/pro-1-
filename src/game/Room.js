import { RuleEngine } from './RuleEngine.js';
import { kafkaProducer } from '../events/kafkaProducer.js';
import { dbClient } from '../db/dbClient.js';
import { config } from '../config.js';

export const ROOM_STATES = {
  LOBBY: 'LOBBY',
  BRIEFING: 'BRIEFING',
  PLAYING: 'PLAYING',
  ENDED: 'ENDED'
};

const BRIEFING_SECONDS = 6;

export class Room {
  /**
   * @param {import('socket.io').Server|null} io - Socket.io server used for broadcasts (null in tests)
   */
  constructor(io, code, hostId, hostName, hostAvatar = '🦊', isPublic = true) {
    this.io = io;
    this.code = code;
    this.hostId = hostId;
    this.isPublic = isPublic;
    this.state = ROOM_STATES.LOBBY;
    this.createdAt = Date.now();
    this.lastActivity = Date.now();

    this.players = new Map(); // socketId -> Player
    this.addPlayer(hostId, hostName, hostAvatar, true);

    this.settings = {
      roundDuration: config.game.defaultRoundTime,
      wireCount: 4,
      saboteurCount: 1
    };

    this.puzzle = null;
    this.saboteurId = null;
    this.playerAssignments = {};
    this.timer = this.settings.roundDuration;
    this.endsAt = 0;
    this.timerInterval = null;
    this.briefingInterval = null;
    this.cutWires = [];
    this.result = null; // 'DEFUSED' | 'EXPLODED' | 'ABORTED'
    this.resultReason = '';
    this.scores = { defusers: 0, saboteurs: 0 };
    this.wireStatus = {};
  }

  emit(event, payload) {
    if (this.io) this.io.to(this.code).emit(event, payload);
  }

  emitTo(socketId, event, payload) {
    if (this.io) this.io.to(socketId).emit(event, payload);
  }

  touch() {
    this.lastActivity = Date.now();
  }

  isFull() {
    return this.players.size >= config.game.maxPlayers;
  }

  addPlayer(id, name, avatar = '👤', isHost = false) {
    if (this.isFull()) return false;
    this.players.set(id, {
      id,
      name: name || `Agent_${id.substring(0, 4)}`,
      avatar: avatar || '👤',
      isHost,
      isReady: true,
      score: 0
    });
    this.touch();
    return true;
  }

  removePlayer(id) {
    const wasSaboteur = id === this.saboteurId;
    this.players.delete(id);
    this.touch();

    if (this.hostId === id && this.players.size > 0) {
      const nextHost = this.players.values().next().value;
      this.hostId = nextHost.id;
      nextHost.isHost = true;
    }

    const inMatch = this.state === ROOM_STATES.PLAYING || this.state === ROOM_STATES.BRIEFING;
    if (!inMatch || this.players.size === 0) return;

    if (wasSaboteur) {
      this.endGame('DEFUSED', 'The Saboteur fled the scene! Bomb safely disarmed. Defusers win!');
    } else if (this.players.size < config.game.minPlayers) {
      this.endGame('ABORTED', 'Too many agents disconnected. Mission aborted.');
    }
  }

  updateSettings(settings = {}) {
    if (this.state !== ROOM_STATES.LOBBY) return;
    if (typeof settings.isPublic === 'boolean') {
      this.isPublic = settings.isPublic;
    }
    const duration = parseInt(settings.roundDuration, 10);
    if (Number.isFinite(duration)) {
      this.settings.roundDuration = Math.max(20, Math.min(120, duration));
    }
    const wires = parseInt(settings.wireCount, 10);
    if (Number.isFinite(wires)) {
      this.settings.wireCount = Math.max(4, Math.min(5, wires));
    }
    this.touch();
  }

  canStart() {
    return this.state === ROOM_STATES.LOBBY && this.players.size >= config.game.minPlayers;
  }

  startBriefing() {
    if (!this.canStart()) return false;
    this.state = ROOM_STATES.BRIEFING;
    this.cutWires = [];
    this.result = null;
    this.resultReason = '';
    this.touch();

    const playerList = Array.from(this.players.values());
    this.saboteurId = playerList[Math.floor(Math.random() * playerList.length)].id;

    this.puzzle = RuleEngine.generatePuzzle(playerList.length, this.settings.wireCount);
    this.playerAssignments = RuleEngine.assignPlayerClues(playerList, this.puzzle, this.saboteurId);

    this.wireStatus = {};
    this.puzzle.activeWires.forEach(w => { this.wireStatus[w] = 'intact'; });

    kafkaProducer.emitMatchEvent('MATCH_BRIEFING', {
      roomCode: this.code,
      playerCount: this.players.size,
      wires: this.puzzle.activeWires,
      timestamp: Date.now()
    });

    playerList.forEach(player => {
      const assignment = this.playerAssignments[player.id];
      this.emitTo(player.id, 'role_assigned', {
        role: assignment.role,
        isSaboteur: assignment.isSaboteur,
        clues: assignment.clues,
        objective: assignment.objective,
        truthIntel: assignment.truthIntel || null
      });
    });

    let countdown = BRIEFING_SECONDS;
    this.emit('briefing_started', { countdown, activeWires: this.puzzle.activeWires });

    this.clearTimers();
    this.briefingInterval = setInterval(() => {
      if (this.state !== ROOM_STATES.BRIEFING) {
        this.clearTimers();
        return;
      }
      countdown--;
      this.emit('briefing_tick', { countdown });
      if (countdown <= 0) {
        clearInterval(this.briefingInterval);
        this.briefingInterval = null;
        this.startGame();
      }
    }, 1000);

    return true;
  }

  startGame() {
    this.state = ROOM_STATES.PLAYING;
    this.timer = this.settings.roundDuration;
    this.endsAt = Date.now() + this.timer * 1000;

    this.emit('game_started', {
      duration: this.timer,
      endsAt: this.endsAt,
      serverNow: Date.now(),
      activeWires: this.puzzle.activeWires,
      wireStatus: this.wireStatus,
      cutsNeeded: this.puzzle.cutsNeeded
    });

    if (this.timerInterval) clearInterval(this.timerInterval);
    this.timerInterval = setInterval(() => {
      // Derive from wall clock so interval drift never extends the round
      this.timer = Math.max(0, Math.ceil((this.endsAt - Date.now()) / 1000));
      this.emit('clock_tick', { timer: this.timer, endsAt: this.endsAt, serverNow: Date.now() });

      if (this.timer <= 0) {
        this.endGame('EXPLODED', 'Time expired! The bomb detonated. Saboteur wins!');
      }
    }, 1000);
  }

  cutWire(socketId, wireColor) {
    if (this.state !== ROOM_STATES.PLAYING || !this.puzzle) return;
    if (typeof wireColor !== 'string' || !this.puzzle.activeWires.includes(wireColor)) return;
    if (this.wireStatus[wireColor] === 'cut') return;

    const player = this.players.get(socketId);
    if (!player) return;
    this.touch();

    this.wireStatus[wireColor] = 'cut';

    const expectedWire = this.puzzle.safeCutSequence[this.cutWires.length];
    const isForbidden = this.puzzle.forbiddenWires.includes(wireColor);
    const isCorrect = wireColor === expectedWire && !isForbidden;

    this.cutWires.push({
      wire: wireColor,
      cutBy: socketId,
      cutByName: player.name,
      timestamp: Date.now(),
      correct: isCorrect
    });

    this.emit('wire_cut_event', {
      wire: wireColor,
      cutByName: player.name,
      correct: isCorrect,
      wireStatus: this.wireStatus,
      cutsRemaining: this.puzzle.cutsNeeded - this.cutWires.length
    });

    if (isForbidden) {
      this.endGame('EXPLODED', `BOOM! ${player.name} cut the FORBIDDEN ${wireColor.toUpperCase()} wire! Instant detonation. Saboteur wins!`);
    } else if (!isCorrect) {
      this.endGame('EXPLODED', `BOOM! Wrong sequence! ${player.name} cut ${wireColor.toUpperCase()} out of order. Saboteur wins!`);
    } else if (this.cutWires.length === this.puzzle.cutsNeeded) {
      this.endGame('DEFUSED', `MISSION ACCOMPLISHED! All ${this.puzzle.cutsNeeded} disarm wires severed in perfect sequence. Defusers win!`);
    }
  }

  clearTimers() {
    if (this.timerInterval) clearInterval(this.timerInterval);
    if (this.briefingInterval) clearInterval(this.briefingInterval);
    this.timerInterval = null;
    this.briefingInterval = null;
  }

  endGame(result, reason) {
    if (this.state === ROOM_STATES.ENDED || this.state === ROOM_STATES.LOBBY) return;
    this.clearTimers();
    this.state = ROOM_STATES.ENDED;
    this.result = result;
    this.resultReason = reason;
    this.touch();

    if (result === 'DEFUSED') {
      this.scores.defusers++;
      this.players.forEach(p => {
        if (p.id !== this.saboteurId) p.score += 100;
      });
    } else if (result === 'EXPLODED') {
      this.scores.saboteurs++;
      const sab = this.players.get(this.saboteurId);
      if (sab) sab.score += 150;
    }

    const saboteurPlayer = this.players.get(this.saboteurId);
    const saboteurName = saboteurPlayer ? saboteurPlayer.name : 'A departed agent';

    this.emit('game_ended', {
      result,
      reason,
      saboteurId: this.saboteurId,
      saboteurName,
      saboteurAvatar: saboteurPlayer ? saboteurPlayer.avatar : '🦹',
      safeSequence: this.puzzle ? this.puzzle.safeCutSequence : [],
      forbiddenWires: this.puzzle ? this.puzzle.forbiddenWires : [],
      cutHistory: this.cutWires.map(({ wire, cutByName, correct }) => ({ wire, cutByName, correct })),
      scores: this.scores,
      hostId: this.hostId,
      players: Array.from(this.players.values())
    });

    kafkaProducer.emitMatchEvent('MATCH_ENDED', {
      roomCode: this.code,
      result,
      reason,
      saboteurName,
      duration: this.settings.roundDuration - this.timer,
      timestamp: Date.now()
    });

    dbClient.recordMatch({
      roomCode: this.code,
      result,
      saboteurName,
      playerCount: this.players.size,
      timestamp: new Date().toISOString()
    });
  }

  resetToLobby() {
    if (this.state !== ROOM_STATES.ENDED) return false;
    this.clearTimers();
    this.state = ROOM_STATES.LOBBY;
    this.puzzle = null;
    this.saboteurId = null;
    this.playerAssignments = {};
    this.cutWires = [];
    this.result = null;
    this.resultReason = '';
    this.wireStatus = {};
    this.touch();

    this.emit('room_reset_lobby', { room: this.serialize() });
    return true;
  }

  destroy() {
    this.clearTimers();
    this.players.clear();
  }

  serialize() {
    return {
      code: this.code,
      hostId: this.hostId,
      isPublic: this.isPublic,
      state: this.state,
      settings: this.settings,
      maxPlayers: config.game.maxPlayers,
      players: Array.from(this.players.values()),
      scores: this.scores
    };
  }
}
