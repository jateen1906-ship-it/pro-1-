import { RuleEngine } from './RuleEngine.js';
import { kafkaProducer } from '../events/kafkaProducer.js';
import { dbClient } from '../db/dbClient.js';

export const ROOM_STATES = {
  LOBBY: 'LOBBY',
  BRIEFING: 'BRIEFING',
  PLAYING: 'PLAYING',
  ENDED: 'ENDED'
};

export class Room {
  constructor(code, hostId, hostName, hostAvatar = '🦊', isPublic = true) {
    this.code = code;
    this.hostId = hostId;
    this.isPublic = isPublic;
    this.state = ROOM_STATES.LOBBY;
    this.createdAt = Date.now();
    
    // Players map: socketId -> Player
    this.players = new Map();
    this.addPlayer(hostId, hostName, hostAvatar, true);

    // Settings
    this.settings = {
      roundDuration: 45, // seconds
      wireCount: 4,      // 4 or 5
      saboteurCount: 1
    };

    // Game state
    this.puzzle = null;
    this.saboteurId = null;
    this.playerAssignments = {};
    this.timer = 45;
    this.timerInterval = null;
    this.cutWires = []; // list of wires cut in order: [{ wire, cutBy, cutByName, timestamp, correct }]
    this.result = null; // 'DEFUSED' | 'EXPLODED' | 'TIMEOUT'
    this.resultReason = '';
    this.scores = { defusers: 0, saboteurs: 0 };
    this.wireStatus = {}; // wireColor -> 'intact' | 'cut'
  }

  addPlayer(id, name, avatar = '👤', isHost = false) {
    if (this.players.size >= 10) return false;
    this.players.set(id, {
      id,
      name: name || `Agent_${id.substring(0, 4)}`,
      avatar: avatar || '👤',
      isHost,
      isReady: isHost,
      score: 0,
      role: null
    });
    return true;
  }

  removePlayer(id) {
    this.players.delete(id);
    if (this.hostId === id && this.players.size > 0) {
      // Reassign host
      const nextHost = this.players.values().next().value;
      this.hostId = nextHost.id;
      nextHost.isHost = true;
    }
    // If not enough players in-game, abort
    if (this.state === ROOM_STATES.PLAYING && this.players.size < 2) {
      this.endGame('TIMEOUT', 'Too many players disconnected. Mission aborted.');
    }
  }

  updateSettings(settings) {
    if (this.state !== ROOM_STATES.LOBBY) return;
    if (settings.isPublic !== undefined) {
      this.isPublic = Boolean(settings.isPublic);
    }
    if (settings.roundDuration) {
      this.settings.roundDuration = Math.max(20, Math.min(120, parseInt(settings.roundDuration, 10)));
    }
    if (settings.wireCount) {
      this.settings.wireCount = Math.max(4, Math.min(5, parseInt(settings.wireCount, 10)));
    }
  }

  canStart() {
    return this.state === ROOM_STATES.LOBBY && this.players.size >= 2;
  }

  startBriefing(io) {
    if (!this.canStart()) return false;
    this.state = ROOM_STATES.BRIEFING;
    this.cutWires = [];
    this.result = null;
    this.resultReason = '';

    // Pick 1 random player as saboteur
    const playerList = Array.from(this.players.values());
    const randomSaboteur = playerList[Math.floor(Math.random() * playerList.length)];
    this.saboteurId = randomSaboteur.id;

    // Generate puzzle
    this.puzzle = RuleEngine.generatePuzzle(playerList.length, this.settings.wireCount);
    this.playerAssignments = RuleEngine.assignPlayerClues(playerList, this.puzzle, this.saboteurId);

    // Initial wire statuses
    this.wireStatus = {};
    this.puzzle.activeWires.forEach(w => {
      this.wireStatus[w] = 'intact';
    });

    // Notify telemetry
    kafkaProducer.emitMatchEvent('MATCH_BRIEFING', {
      roomCode: this.code,
      playerCount: this.players.size,
      wires: this.puzzle.activeWires,
      timestamp: Date.now()
    });

    // Send private clues to each player
    playerList.forEach(player => {
      const assignment = this.playerAssignments[player.id];
      io.to(player.id).emit('role_assigned', {
        role: assignment.role,
        isSaboteur: assignment.isSaboteur,
        clues: assignment.clues,
        objective: assignment.objective,
        truthIntel: assignment.truthIntel || null
      });
    });

    // Broadcast briefing countdown (5 seconds)
    let countdown = 5;
    io.to(this.code).emit('briefing_started', { countdown, activeWires: this.puzzle.activeWires });

    const briefingInterval = setInterval(() => {
      countdown--;
      io.to(this.code).emit('briefing_tick', { countdown });
      if (countdown <= 0) {
        clearInterval(briefingInterval);
        this.startGame(io);
      }
    }, 1000);

    return true;
  }

  startGame(io) {
    this.state = ROOM_STATES.PLAYING;
    this.timer = this.settings.roundDuration;

    io.to(this.code).emit('game_started', {
      duration: this.timer,
      activeWires: this.puzzle.activeWires,
      wireStatus: this.wireStatus
    });

    // Authoritative Server Clock
    if (this.timerInterval) clearInterval(this.timerInterval);
    this.timerInterval = setInterval(() => {
      this.timer--;
      io.to(this.code).emit('clock_tick', { timer: this.timer });

      if (this.timer <= 0) {
        clearInterval(this.timerInterval);
        this.endGame('EXPLODED', 'Time expired! The bomb detonated. Saboteur wins!', io);
      }
    }, 1000);
  }

  cutWire(socketId, wireColor, io) {
    if (this.state !== ROOM_STATES.PLAYING) return;
    if (!this.puzzle.activeWires.includes(wireColor)) return;
    if (this.wireStatus[wireColor] === 'cut') return; // already cut

    const player = this.players.get(socketId);
    const playerName = player ? player.name : 'Unknown';

    // Mark wire cut
    this.wireStatus[wireColor] = 'cut';
    
    // Check against safe sequence
    const currentStepIndex = this.cutWires.length;
    const expectedWire = this.puzzle.safeCutSequence[currentStepIndex];
    const isForbidden = this.puzzle.forbiddenWires.includes(wireColor);

    const isCorrect = (wireColor === expectedWire && !isForbidden);

    this.cutWires.push({
      wire: wireColor,
      cutBy: socketId,
      cutByName: playerName,
      timestamp: Date.now(),
      correct: isCorrect
    });

    // Broadcast wire cut animation event
    io.to(this.code).emit('wire_cut_event', {
      wire: wireColor,
      cutByName: playerName,
      correct: isCorrect,
      wireStatus: this.wireStatus,
      cutsRemaining: this.puzzle.cutsNeeded - this.cutWires.length
    });

    // Check outcome
    if (isForbidden) {
      this.endGame('EXPLODED', `BOOM! ${playerName} cut the FORBIDDEN ${wireColor.toUpperCase()} wire! Instant detonation. Saboteur wins!`, io);
      return;
    }

    if (!isCorrect) {
      this.endGame('EXPLODED', `BOOM! Wrong sequence! ${playerName} cut ${wireColor.toUpperCase()} out of order. Detonation triggered! Saboteur wins!`, io);
      return;
    }

    // If correct wire cut, check if all required cuts are completed
    if (this.cutWires.length === this.puzzle.cutsNeeded) {
      this.endGame('DEFUSED', `MISSION ACCOMPLISHED! All ${this.puzzle.cutsNeeded} disarm wires severed in perfect sequence. Defusers win!`, io);
    }
  }

  endGame(result, reason, io) {
    if (this.timerInterval) clearInterval(this.timerInterval);
    this.state = ROOM_STATES.ENDED;
    this.result = result;
    this.resultReason = reason;

    if (result === 'DEFUSED') {
      this.scores.defusers++;
      this.players.forEach(p => {
        if (p.id !== this.saboteurId) p.score += 100;
      });
    } else {
      this.scores.saboteurs++;
      if (this.saboteurId && this.players.has(this.saboteurId)) {
        this.players.get(this.saboteurId).score += 150;
      }
    }

    const saboteurPlayer = this.players.get(this.saboteurId);
    const saboteurName = saboteurPlayer ? saboteurPlayer.name : 'Unknown';

    // Broadcast end state
    io.to(this.code).emit('game_ended', {
      result,
      reason,
      saboteurId: this.saboteurId,
      saboteurName,
      safeSequence: this.puzzle.safeCutSequence,
      forbiddenWires: this.puzzle.forbiddenWires,
      cutHistory: this.cutWires,
      scores: this.scores,
      players: Array.from(this.players.values())
    });

    // Async telemetry and db record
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

  resetToLobby(io) {
    this.state = ROOM_STATES.LOBBY;
    this.puzzle = null;
    this.saboteurId = null;
    this.cutWires = [];
    this.result = null;
    this.resultReason = '';
    this.wireStatus = {};

    io.to(this.code).emit('room_reset_lobby', {
      room: this.serialize()
    });
  }

  serialize() {
    return {
      code: this.code,
      hostId: this.hostId,
      isPublic: this.isPublic,
      state: this.state,
      settings: this.settings,
      players: Array.from(this.players.values()),
      scores: this.scores
    };
  }
}
