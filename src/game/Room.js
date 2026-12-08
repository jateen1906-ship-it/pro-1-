import { RuleEngine, seededRng, LANGS } from './RuleEngine.js';
import { kafkaProducer } from '../events/kafkaProducer.js';
import { dbClient } from '../db/dbClient.js';
import { config } from '../config.js';
import { analytics } from '../analytics.js';
import { makeBot, BotDirector } from './bots.js';

export const ROOM_STATES = {
  LOBBY: 'LOBBY',
  BRIEFING: 'BRIEFING',
  PLAYING: 'PLAYING',
  ENDED: 'ENDED'
};

/** custom: normal squads · quick: public auto-looping · practice: solo + bots · daily: seeded daily bomb */
export const ROOM_MODES = ['custom', 'quick', 'practice', 'daily'];

const BRIEFING_SECONDS = 6;
const QUICK_FIRST_START_MS = 20000;
// When nobody else is online there is no one to wait for: fill with bots fast so a lone visitor plays within seconds.
const QUICK_SOLO_START_MS = 6000;
const QUICK_NEXT_START_MS = 15000;
const QUICK_RETURN_TO_LOBBY_MS = 9000;
const ENGINEER_MIN_PLAYERS = 5;
const DOUBLE_SABOTEUR_MIN_PLAYERS = 7;
const SYSTEM = { id: 'system', name: 'SYSTEM', avatar: '⚙️' };

export function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

export class Room {
  /**
   * @param {import('socket.io').Server|null} io - Socket.io server used for broadcasts (null in tests)
   */
  constructor(io, code, hostId, hostName, hostAvatar = '🦊', isPublic = true, opts = {}) {
    this.io = io;
    this.code = code;
    this.hostId = hostId;
    this.isPublic = isPublic;
    this.mode = ROOM_MODES.includes(opts.mode) ? opts.mode : 'custom';
    this.state = ROOM_STATES.LOBBY;
    this.createdAt = Date.now();
    this.lastActivity = Date.now();

    this.players = new Map(); // socketId -> Player
    this.addPlayer(hostId, hostName, hostAvatar, true, false, opts.lang);

    this.settings = {
      roundDuration: config.game.defaultRoundTime,
      wireCount: this.mode === 'daily' ? 5 : 4,
      saboteurCount: 1,
      engineer: true
    };

    this.puzzle = null;
    this.saboteurIds = [];
    this.engineerId = null;
    this.scanUsed = false;
    this.playerAssignments = {};
    this.timer = this.settings.roundDuration;
    this.endsAt = 0;
    this.timerInterval = null;
    this.briefingInterval = null;
    this.autoTimer = null;
    this.autoStartAt = 0;
    this.loopTimer = null;
    this.cutWires = [];
    this.result = null; // 'DEFUSED' | 'EXPLODED' | 'ABORTED'
    this.resultReason = '';
    this.scores = { defusers: 0, saboteurs: 0 };
    this.wireStatus = {};
    this.bots = new BotDirector(this);
  }

  /** Backwards-compatible single saboteur accessor. */
  get saboteurId() {
    return this.saboteurIds[0] || null;
  }

  isSaboteur(id) {
    return this.saboteurIds.includes(id);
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

  addPlayer(id, name, avatar = '👤', isHost = false, isBot = false, lang = 'en') {
    // Real players bump a bot out of a full lobby
    if (this.isFull() && !isBot && this.state === ROOM_STATES.LOBBY) {
      const bot = Array.from(this.players.values()).find(p => p.isBot);
      if (bot) this.players.delete(bot.id);
    }
    if (this.isFull()) return false;
    this.players.set(id, {
      id,
      name: name || `Agent_${id.substring(0, 4)}`,
      avatar: avatar || '👤',
      isHost,
      isBot,
      lang: LANGS.includes(lang) ? lang : 'en',
      isReady: true,
      score: 0
    });
    this.touch();
    return true;
  }

  hasRoomForHuman() {
    return !this.isFull() || (this.state === ROOM_STATES.LOBBY && this.botCount() > 0);
  }

  humanCount() {
    let n = 0;
    for (const p of this.players.values()) if (!p.isBot) n++;
    return n;
  }

  botCount() {
    return this.players.size - this.humanCount();
  }

  addBot() {
    if (this.state !== ROOM_STATES.LOBBY || this.isFull()) return null;
    const bot = makeBot(new Set(Array.from(this.players.values()).map(p => p.name)));
    this.addPlayer(bot.id, bot.name, bot.avatar, false, true);
    return this.players.get(bot.id);
  }

  removeBots() {
    if (this.state !== ROOM_STATES.LOBBY) return;
    for (const p of Array.from(this.players.values())) if (p.isBot) this.players.delete(p.id);
  }

  broadcastChat(player, message, isQuickCallout = false) {
    this.emit('new_chat', {
      senderId: player.id,
      senderName: player.name,
      senderAvatar: player.avatar,
      message,
      isQuickCallout,
      isBot: Boolean(player.isBot),
      isSystem: player.id === SYSTEM.id,
      timestamp: Date.now()
    });
  }

  noteChat(senderId, text) {
    if (this.state === ROOM_STATES.PLAYING) this.bots.noteChat(senderId, text);
  }

  removePlayer(id) {
    const wasSaboteur = this.isSaboteur(id);
    this.players.delete(id);
    this.touch();

    if (this.hostId === id) {
      const nextHost = Array.from(this.players.values()).find(p => !p.isBot);
      if (nextHost) {
        this.hostId = nextHost.id;
        nextHost.isHost = true;
      }
    }

    const inMatch = this.state === ROOM_STATES.PLAYING || this.state === ROOM_STATES.BRIEFING;
    if (!inMatch || this.humanCount() === 0) return;

    const saboteursLeft = this.saboteurIds.filter(s => this.players.has(s)).length;
    if (wasSaboteur && saboteursLeft === 0) {
      this.endGame('DEFUSED', 'The saboteur left the game. Defusers win.');
    } else if (this.players.size < config.game.minPlayers) {
      this.endGame('ABORTED', 'Too many players left, so the round was cancelled.');
    }
  }

  updateSettings(settings = {}) {
    if (this.state !== ROOM_STATES.LOBBY || this.mode === 'daily') return;
    if (typeof settings.isPublic === 'boolean') this.isPublic = settings.isPublic;
    if (typeof settings.engineer === 'boolean') this.settings.engineer = settings.engineer;
    const duration = parseInt(settings.roundDuration, 10);
    if (Number.isFinite(duration)) this.settings.roundDuration = Math.max(20, Math.min(120, duration));
    const wires = parseInt(settings.wireCount, 10);
    if (Number.isFinite(wires)) this.settings.wireCount = Math.max(4, Math.min(5, wires));
    const sabs = parseInt(settings.saboteurCount, 10);
    if (Number.isFinite(sabs)) this.settings.saboteurCount = Math.max(1, Math.min(2, sabs));
    this.touch();
  }

  canStart() {
    return this.state === ROOM_STATES.LOBBY && this.players.size >= config.game.minPlayers;
  }

  // ---------- Quick Play auto-loop ----------
  scheduleAutoStart(ms) {
    if (this.mode !== 'quick') return;
    clearTimeout(this.autoTimer);
    this.autoStartAt = Date.now() + ms;
    this.emit('autostart_scheduled', { at: this.autoStartAt, serverNow: Date.now() });
    this.autoTimer = setTimeout(() => this.autoStartFire(), ms);
  }

  autoStartFire() {
    this.autoTimer = null;
    this.autoStartAt = 0;
    if (this.state !== ROOM_STATES.LOBBY || this.humanCount() === 0) return;
    while (this.players.size < 4 && this.addBot()) { /* fill with bots */ }
    analytics.autoStart();
    this.startBriefing();
  }

  cancelAutoStart() {
    clearTimeout(this.autoTimer);
    this.autoTimer = null;
    this.autoStartAt = 0;
  }

  startBriefing() {
    if (!this.canStart()) return false;
    this.cancelAutoStart();
    this.state = ROOM_STATES.BRIEFING;
    this.cutWires = [];
    this.result = null;
    this.resultReason = '';
    this.scanUsed = false;
    this.touch();

    const playerList = Array.from(this.players.values());
    const n = playerList.length;
    const sabCount = this.settings.saboteurCount === 2 && n >= DOUBLE_SABOTEUR_MIN_PLAYERS ? 2 : 1;

    // Daily bomb: same puzzle for everyone today, and the human is always a defuser
    const rng = this.mode === 'daily' ? seededRng(`daily-${todayKey()}`) : Math.random;
    const candidates = this.mode === 'daily' ? playerList.filter(p => p.isBot) : playerList;
    const pool = [...candidates].sort(() => Math.random() - 0.5);
    this.saboteurIds = pool.slice(0, sabCount).map(p => p.id);

    const defusers = playerList.filter(p => !this.isSaboteur(p.id));
    this.engineerId = this.settings.engineer && n >= ENGINEER_MIN_PLAYERS
      ? defusers[Math.floor(Math.random() * defusers.length)].id
      : null;

    this.puzzle = RuleEngine.generatePuzzle(n, this.settings.wireCount, { rng, saboteurCount: sabCount });
    this.playerAssignments = RuleEngine.assignPlayerClues(playerList, this.puzzle, this.saboteurIds, { engineerId: this.engineerId });

    this.wireStatus = {};
    this.puzzle.activeWires.forEach(w => { this.wireStatus[w] = 'intact'; });

    analytics.matchStarted(this);
    kafkaProducer.emitMatchEvent('MATCH_BRIEFING', {
      roomCode: this.code,
      playerCount: n,
      wires: this.puzzle.activeWires,
      timestamp: Date.now()
    });

    playerList.forEach(player => {
      const a = this.playerAssignments[player.id];
      this.emitTo(player.id, 'role_assigned', {
        role: a.role,
        isSaboteur: a.isSaboteur,
        isEngineer: a.isEngineer,
        clues: a.clues,
        objective: a.objective,
        truthIntel: a.truthIntel || null,
        saboteurCount: sabCount,
        mode: this.mode
      });
    });

    let countdown = BRIEFING_SECONDS;
    this.emit('briefing_started', { countdown, activeWires: this.puzzle.activeWires, saboteurCount: sabCount, hasEngineer: Boolean(this.engineerId) });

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
      cutsNeeded: this.puzzle.cutsNeeded,
      players: Array.from(this.players.values()).map(({ id, name, avatar, isBot }) => ({ id, name, avatar, isBot }))
    });
    this.bots.onRoundStart();

    if (this.timerInterval) clearInterval(this.timerInterval);
    this.timerInterval = setInterval(() => {
      this.timer = Math.max(0, Math.ceil((this.endsAt - Date.now()) / 1000));
      this.emit('clock_tick', { timer: this.timer, endsAt: this.endsAt, serverNow: Date.now() });

      if (this.timer <= 0) {
        this.endGame('EXPLODED', 'Time ran out and the bomb went off. Saboteur wins.');
      } else {
        this.bots.tick();
      }
    }, 1000);
  }

  /** Engineer's one-time scanner: privately reveals whether a player's manual is tampered. */
  scanPlayer(engineerId, targetId) {
    if (this.state !== ROOM_STATES.PLAYING || this.scanUsed) return null;
    if (engineerId !== this.engineerId || targetId === engineerId) return null;
    const target = this.players.get(targetId);
    if (!target) return null;
    this.scanUsed = true;
    const tampered = this.isSaboteur(targetId);
    this.emitTo(engineerId, 'scan_result', { targetId, targetName: target.name, tampered });
    this.broadcastChat(SYSTEM, 'The engineer just used their scanner.');
    return { target, tampered };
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

    this.bots.onCut();

    if (this.isSaboteur(socketId) && !isCorrect) {
      this.endGame('DEFUSED', `Caught! ${player.name} was a saboteur and tried to cut ${wireColor.toUpperCase()}. The tamper sensor tripped. Defusers win.`);
    } else if (isForbidden) {
      this.endGame('EXPLODED', `${player.name} cut ${wireColor.toUpperCase()}, the rigged wire. Saboteurs win.`);
    } else if (!isCorrect) {
      this.endGame('EXPLODED', `${player.name} cut ${wireColor.toUpperCase()} out of order. Saboteurs win.`);
    } else if (this.cutWires.length === this.puzzle.cutsNeeded) {
      this.endGame('DEFUSED', `All ${this.puzzle.cutsNeeded} wires cut in the right order. Defusers win.`);
    }
  }

  clearTimers() {
    this.bots.stop();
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
      this.players.forEach(p => { if (!this.isSaboteur(p.id)) p.score += 100; });
    } else if (result === 'EXPLODED') {
      this.scores.saboteurs++;
      this.saboteurIds.forEach(id => {
        const sab = this.players.get(id);
        if (sab) sab.score += 150;
      });
    }

    const saboteurs = this.saboteurIds.map(id => {
      const p = this.players.get(id);
      return { id, name: p ? p.name : 'A departed agent', avatar: p ? p.avatar : '🦹' };
    });
    const saboteurName = saboteurs.map(s => s.name).join(' & ');

    this.emit('game_ended', {
      result,
      reason,
      mode: this.mode,
      dailyKey: this.mode === 'daily' ? todayKey() : null,
      elapsed: this.settings.roundDuration - this.timer,
      saboteurIds: this.saboteurIds,
      saboteurs,
      saboteurId: this.saboteurId,
      saboteurName,
      saboteurAvatar: saboteurs[0] ? saboteurs[0].avatar : '🦹',
      engineerId: this.engineerId,
      safeSequence: this.puzzle ? this.puzzle.safeCutSequence : [],
      forbiddenWires: this.puzzle ? this.puzzle.forbiddenWires : [],
      cutHistory: this.cutWires.map(({ wire, cutByName, correct }) => ({ wire, cutByName, correct })),
      scores: this.scores,
      hostId: this.hostId,
      players: Array.from(this.players.values()),
      autoReturnMs: this.mode === 'quick' ? QUICK_RETURN_TO_LOBBY_MS : 0
    });

    analytics.matchFinished(this, result);
    kafkaProducer.emitMatchEvent('MATCH_ENDED', {
      roomCode: this.code, result, reason, saboteurName,
      duration: this.settings.roundDuration - this.timer,
      timestamp: Date.now()
    });
    dbClient.recordMatch({
      roomCode: this.code, result, saboteurName,
      playerCount: this.players.size,
      timestamp: new Date().toISOString()
    });

    // Public Quick Play rooms keep the party going automatically
    if (this.mode === 'quick') {
      clearTimeout(this.loopTimer);
      this.loopTimer = setTimeout(() => this.resetToLobby(), QUICK_RETURN_TO_LOBBY_MS);
    }
  }

  resetToLobby() {
    if (this.state !== ROOM_STATES.ENDED) return false;
    this.clearTimers();
    clearTimeout(this.loopTimer);
    this.state = ROOM_STATES.LOBBY;
    this.puzzle = null;
    this.saboteurIds = [];
    this.engineerId = null;
    this.playerAssignments = {};
    this.cutWires = [];
    this.result = null;
    this.resultReason = '';
    this.wireStatus = {};
    this.touch();

    this.emit('room_reset_lobby', { room: this.serialize() });
    if (this.mode === 'quick') this.scheduleAutoStart(QUICK_NEXT_START_MS);
    return true;
  }

  destroy() {
    this.clearTimers();
    this.cancelAutoStart();
    clearTimeout(this.loopTimer);
    this.players.clear();
  }

  serialize() {
    return {
      code: this.code,
      hostId: this.hostId,
      isPublic: this.isPublic,
      mode: this.mode,
      state: this.state,
      settings: this.settings,
      maxPlayers: config.game.maxPlayers,
      players: Array.from(this.players.values()),
      scores: this.scores,
      autoStartAt: this.autoStartAt || 0,
      serverNow: Date.now()
    };
  }
}

export { QUICK_FIRST_START_MS, QUICK_SOLO_START_MS };
