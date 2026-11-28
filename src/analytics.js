/**
 * Lightweight, privacy-friendly game analytics (in memory, no third parties).
 * Players are identified only by a random anonymous id generated in their browser.
 *
 * Note: on Render's free plan memory resets on every deploy/restart, so treat these
 * as "since last restart" numbers. The daily snapshot workflow can archive them.
 */

const MAX_DAYS = 30;
const TRACKABLE = new Set(['share_result', 'share_invite', 'tutorial_done', 'tutorial_skip', 'level_up']);

function dayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function blankDay() {
  return {
    players: new Set(),
    newPlayers: new Set(),
    returning: new Set(),
    roundsByPlayer: new Map(),
    matchesStarted: 0,
    matchesFinished: 0,
    results: {},
    modes: {},
    rematches: 0,
    autoStarts: 0,
    events: {},
    peakConcurrent: 0
  };
}

class Analytics {
  constructor() {
    this.days = new Map();
    this.socketPid = new Map(); // socketId -> anonymous player id
    this.startedAt = Date.now();
  }

  today() {
    const key = dayKey();
    if (!this.days.has(key)) {
      this.days.set(key, blankDay());
      while (this.days.size > MAX_DAYS) this.days.delete(this.days.keys().next().value);
    }
    return this.days.get(key);
  }

  /** Called on socket connect with data from the client's handshake. */
  identify(socketId, auth = {}) {
    const pid = typeof auth.pid === 'string' && /^[a-z0-9]{8,40}$/i.test(auth.pid) ? auth.pid : null;
    if (!pid) return;
    this.socketPid.set(socketId, pid);
    const d = this.today();
    d.players.add(pid);
    const firstSeen = typeof auth.firstSeen === 'string' ? auth.firstSeen.slice(0, 10) : dayKey();
    if (firstSeen >= dayKey()) d.newPlayers.add(pid);
    else d.returning.add(pid);
  }

  forget(socketId) {
    this.socketPid.delete(socketId);
  }

  concurrent(count) {
    const d = this.today();
    if (count > d.peakConcurrent) d.peakConcurrent = count;
  }

  matchStarted(room) {
    const d = this.today();
    d.matchesStarted++;
    d.modes[room.mode] = (d.modes[room.mode] || 0) + 1;
  }

  matchFinished(room, result) {
    const d = this.today();
    d.matchesFinished++;
    d.results[result] = (d.results[result] || 0) + 1;
    for (const id of room.players.keys()) {
      const pid = this.socketPid.get(id);
      if (pid) d.roundsByPlayer.set(pid, (d.roundsByPlayer.get(pid) || 0) + 1);
    }
  }

  rematch() { this.today().rematches++; }
  autoStart() { this.today().autoStarts++; }

  event(socketId, name) {
    if (!TRACKABLE.has(name)) return;
    const d = this.today();
    d.events[name] = (d.events[name] || 0) + 1;
  }

  summary() {
    const days = [];
    for (const [date, d] of this.days) {
      const rounds = [...d.roundsByPlayer.values()];
      const playersWhoPlayed = rounds.length;
      days.push({
        date,
        uniquePlayers: d.players.size,
        newPlayers: d.newPlayers.size,
        returningPlayers: d.returning.size,
        returningPct: d.players.size ? Math.round((d.returning.size / d.players.size) * 100) : 0,
        playersWhoPlayed,
        avgRoundsPerPlayer: playersWhoPlayed ? +(rounds.reduce((a, b) => a + b, 0) / playersWhoPlayed).toFixed(2) : 0,
        players3PlusRounds: rounds.filter(r => r >= 3).length,
        matchesStarted: d.matchesStarted,
        matchesFinished: d.matchesFinished,
        rematches: d.rematches,
        rematchPct: d.matchesFinished ? Math.round((d.rematches / d.matchesFinished) * 100) : 0,
        autoStarts: d.autoStarts,
        peakConcurrent: d.peakConcurrent,
        results: d.results,
        modes: d.modes,
        events: d.events
      });
    }
    return { since: new Date(this.startedAt).toISOString(), days: days.reverse() };
  }
}

export const analytics = new Analytics();
