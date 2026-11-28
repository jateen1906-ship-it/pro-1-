/**
 * Player progression stored in the browser (no account needed):
 * XP, levels, titles, role stats, unlockable avatars and the daily streak.
 */

const KEY = 'ds_progress_v1';

const safeGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const safeSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* sandboxed */ } };

export const TITLES = [
  [1, 'Rookie'],
  [3, 'Wire Cutter'],
  [5, 'Bomb Tech'],
  [8, 'Demolition Expert'],
  [12, 'Shadow Operative'],
  [16, 'Legendary Defuser']
];

export const AVATAR_UNLOCKS = [
  ['🧨', 3],
  ['👽', 5],
  ['🐉', 8],
  ['👑', 12],
  ['💀', 16]
];

const today = () => new Date().toISOString().slice(0, 10);
const yesterday = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);

function blank() {
  return {
    xp: 0,
    games: 0,
    wins: 0,
    defGames: 0, defWins: 0,
    sabGames: 0, sabWins: 0,
    daily: { last: '', streak: 0, best: 0, played: '' },
    firstSeen: today()
  };
}

function load() {
  try {
    const data = JSON.parse(safeGet(KEY) || 'null');
    return data ? { ...blank(), ...data, daily: { ...blank().daily, ...(data.daily || {}) } } : blank();
  } catch {
    return blank();
  }
}

export const progress = {
  data: load(),

  save() { safeSet(KEY, JSON.stringify(this.data)); },

  /** Anonymous random id used only for "do players come back" stats. */
  playerId() {
    let id = safeGet('ds_pid');
    if (!id || !/^[a-z0-9]{8,40}$/i.test(id)) {
      id = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '');
      safeSet('ds_pid', id);
    }
    return id;
  },

  levelFor(xp) { return Math.floor(Math.sqrt(xp / 50)) + 1; },
  xpForLevel(level) { return 50 * (level - 1) ** 2; },

  get level() { return this.levelFor(this.data.xp); },

  get title() {
    let t = TITLES[0][1];
    for (const [lvl, name] of TITLES) if (this.level >= lvl) t = name;
    return t;
  },

  /** 0..1 progress towards the next level. */
  get levelProgress() {
    const cur = this.xpForLevel(this.level);
    const next = this.xpForLevel(this.level + 1);
    return (this.data.xp - cur) / (next - cur);
  },

  isAvatarUnlocked(avatar) {
    const entry = AVATAR_UNLOCKS.find(([a]) => a === avatar);
    return !entry || this.level >= entry[1];
  },

  unlockLevel(avatar) {
    const entry = AVATAR_UNLOCKS.find(([a]) => a === avatar);
    return entry ? entry[1] : 1;
  },

  dailyPlayedToday() { return this.data.daily.played === today(); },

  /** Visible streak (resets to 0 if a day was missed). */
  get dailyStreak() {
    const d = this.data.daily;
    return d.last === today() || d.last === yesterday() ? d.streak : 0;
  },

  /**
   * Apply a finished match. Returns a summary for the debrief screen.
   * @param {{won:boolean, wasSaboteur:boolean, mode:string, elapsed:number, aborted:boolean}} r
   */
  recordMatch(r) {
    const d = this.data;
    if (r.aborted) return { xpGained: 0, leveledUp: false, unlocked: [] };
    const beforeLevel = this.level;

    let xp = 20;
    if (r.won) xp += r.wasSaboteur ? 45 : 30;
    if (r.won && !r.wasSaboteur && r.elapsed > 0 && r.elapsed <= 15) xp += 15; // speed bonus
    if (r.mode === 'practice') xp = Math.round(xp * 0.5);

    let dailyNote = null;
    if (r.mode === 'daily') {
      const first = d.daily.played !== today();
      d.daily.played = today();
      if (r.won && d.daily.last !== today()) {
        d.daily.streak = d.daily.last === yesterday() ? d.daily.streak + 1 : 1;
        d.daily.best = Math.max(d.daily.best, d.daily.streak);
        d.daily.last = today();
        xp += 40 + Math.min(10, d.daily.streak) * 5;
        dailyNote = `🔥 Daily streak: ${d.daily.streak} day${d.daily.streak === 1 ? '' : 's'}!`;
      } else if (!r.won && first) {
        dailyNote = 'Daily bomb failed — try again, or come back tomorrow for a new one.';
      }
    }

    d.xp += xp;
    d.games++;
    if (r.won) d.wins++;
    if (r.wasSaboteur) { d.sabGames++; if (r.won) d.sabWins++; } else { d.defGames++; if (r.won) d.defWins++; }
    this.save();

    const leveledUp = this.level > beforeLevel;
    const unlocked = AVATAR_UNLOCKS.filter(([, lvl]) => lvl > beforeLevel && lvl <= this.level).map(([a]) => a);
    return { xpGained: xp, leveledUp, level: this.level, title: this.title, unlocked, dailyNote };
  }
};
