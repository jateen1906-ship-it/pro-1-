import { RuleEngine, WIRE_COLORS } from './RuleEngine.js';

const BOT_NAMES = ['Nova', 'Bolt', 'Pixel', 'Echo', 'Rook', 'Zed', 'Juno', 'Mako', 'Vex', 'Orbit', 'Sable', 'Kilo'];
const BOT_AVATARS = ['🤖', '👾', '🎯', '⚡'];

const CHATTER_DEFUSER = ['Reading my manual now...', 'Anyone have the first wire?', 'Cross-check before cutting!', 'Hmm, something doesn\'t add up 🤨'];
const CHATTER_SABOTEUR = ['Trust me on this one.', 'My manual is pretty clear 👀', 'Hurry, we\'re running out of time!', 'Someone else is lying, not me.'];

let botCounter = 0;

export function makeBot(existingNames) {
  const free = BOT_NAMES.filter(n => !existingNames.has(`🤖 ${n}`));
  const name = `🤖 ${free.length ? free[Math.floor(Math.random() * free.length)] : `Bot${++botCounter}`}`;
  return {
    id: `bot_${Date.now().toString(36)}_${(++botCounter).toString(36)}`,
    name,
    avatar: BOT_AVATARS[Math.floor(Math.random() * BOT_AVATARS.length)]
  };
}

const rand = (min, max) => min + Math.random() * (max - min);

/** Parse a chat line like "CUT RED FIRST!" into a wire the speaker wants cut. */
export function parseCutCall(text) {
  const t = String(text).toUpperCase();
  if (!/\bCUT\b/.test(t) || /\b(NOT|DON'?T|NEVER|AVOID)\b/.test(t)) return null;
  const hit = WIRE_COLORS.find(w => new RegExp(`\\b${w.toUpperCase()}\\b`).test(t));
  return hit || null;
}

/**
 * Drives every bot in a room during a round:
 *  - reads its manual aloud over the radio (saboteur bots read their fake rule)
 *  - defuser bots cut a wire only when their own clues determine it
 *  - sometimes a bot that doesn't know trusts a recent "CUT X" call — which is
 *    exactly how a human saboteur can fool them
 */
export class BotDirector {
  constructor(room) {
    this.room = room;
    this.timeouts = [];
    this.nextActAt = 0;
    this.lastCall = null; // { wire, fromId, at }
  }

  bots() {
    return Array.from(this.room.players.values()).filter(p => p.isBot);
  }

  later(ms, fn) {
    this.timeouts.push(setTimeout(fn, ms));
  }

  say(bot, message, isQuickCallout = false) {
    if (!this.room.players.has(bot.id)) return;
    this.room.broadcastChat(bot, message, isQuickCallout);
  }

  onRoundStart() {
    this.stop();
    this.nextActAt = Date.now() + rand(7000, 11000);
    this.bots().forEach(bot => {
      const a = this.room.playerAssignments[bot.id];
      if (!a) return;
      const lines = a.sayClues || [];
      let t = rand(1200, 4500);
      lines.forEach(line => {
        this.later(t, () => this.say(bot, `📜 ${line}`));
        t += rand(2500, 4500);
      });
      // Bot engineer scans someone mid-round and reports honestly
      if (a.isEngineer) {
        this.later(t + rand(2000, 6000), () => {
          const targets = Array.from(this.room.players.values()).filter(p => p.id !== bot.id);
          const target = targets[Math.floor(Math.random() * targets.length)];
          const res = target && this.room.scanPlayer(bot.id, target.id);
          if (res) this.say(bot, `🔬 I'm the Engineer. Scanned ${res.target.name}: ${res.tampered ? 'TAMPERED ⚠️' : 'CLEAN ✅'}`, true);
        });
      }
      if (Math.random() < 0.6) {
        const pool = a.isSaboteur ? CHATTER_SABOTEUR : CHATTER_DEFUSER;
        this.later(t + rand(3000, 8000), () => this.say(bot, pool[Math.floor(Math.random() * pool.length)], true));
      }
    });
  }

  noteChat(senderId, text) {
    const wire = parseCutCall(text);
    if (wire) this.lastCall = { wire, fromId: senderId, at: Date.now() };
  }

  onCut() {
    this.nextActAt = Date.now() + rand(4500, 9000);
  }

  /** Called once per second by the room clock. */
  tick() {
    const room = this.room;
    if (room.state !== 'PLAYING' || Date.now() < this.nextActAt) return;

    const cut = room.cutWires.map(c => c.wire);
    const wireCount = room.puzzle.activeWires.length;
    const defuserBots = this.bots().filter(b => !room.isSaboteur(b.id));
    if (defuserBots.length === 0) return;

    // 1. A bot whose own manual knows the next wire
    const knower = defuserBots.find(b => {
      const a = room.playerAssignments[b.id];
      return a && RuleEngine.solveNext(a.clueObjects, cut, wireCount);
    });
    if (knower && Math.random() < 0.4) {
      const wire = RuleEngine.solveNext(room.playerAssignments[knower.id].clueObjects, cut, wireCount);
      this.say(knower, `My manual says ${wire.toUpperCase()} is next. Cutting! ✂️`, true);
      this.later(900, () => room.cutWire(knower.id, wire));
      this.nextActAt = Date.now() + 5000;
      return;
    }

    // 2. A clueless bot trusts a recent "CUT X" call from someone else
    const call = this.lastCall;
    if (call && Date.now() - call.at < 10000 && room.wireStatus[call.wire] === 'intact' && Math.random() < 0.15) {
      const follower = defuserBots.find(b => b.id !== call.fromId &&
        !RuleEngine.solveNext(room.playerAssignments[b.id]?.clueObjects || [], cut, wireCount));
      if (follower) {
        const caller = room.players.get(call.fromId);
        this.say(follower, `Going with ${caller ? caller.name : 'the call'} — cutting ${call.wire.toUpperCase()}!`, true);
        this.lastCall = null;
        this.later(900, () => room.cutWire(follower.id, call.wire));
        this.nextActAt = Date.now() + 5000;
      }
    }
  }

  stop() {
    this.timeouts.forEach(clearTimeout);
    this.timeouts = [];
    this.lastCall = null;
  }
}
