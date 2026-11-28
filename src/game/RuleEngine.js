/**
 * RuleEngine for DEFUSE: SABOTEUR
 *
 * Every puzzle is an ordered "safe cut sequence". Defusers receive true clues
 * that, combined, always pin down the whole sequence. Saboteurs receive fake
 * clues written with the SAME templates as real ones, so they can only be
 * caught by cross-checking and reading people — not by wording.
 *
 * Clues are structured ({ type, ...data, v }) and rendered to text per player
 * language ('en' English, 'hi' Hinglish).
 */

export const WIRE_COLORS = ['red', 'blue', 'green', 'yellow', 'purple'];
export const LANGS = ['en', 'hi'];

const ORD = ['1st', '2nd', '3rd', '4th', '5th'];
const ORD_WORD = ['first', 'second', 'third', 'fourth', 'fifth'];
const U = (w) => w.toUpperCase();

/** Deterministic PRNG (mulberry32) for the daily bomb. */
export function seededRng(seedText) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) {
    h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng = Math.random) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pick = (arr, rng = Math.random) => arr[Math.floor(rng() * arr.length)];

const TEMPLATES = {
  en: {
    first: [
      (c) => `FIRST STEP: Cut the ${U(c.wire)} wire before anything else.`,
      (c) => `PRIMARY CONDUIT: ${U(c.wire)} is the first wire to sever.`,
      (c) => `Start with ${U(c.wire)}. No other wire may be cut first.`
    ],
    position: [
      (c) => `STEP ${c.index + 1}: The ${U(c.wire)} wire is the ${ORD_WORD[c.index]} cut.`,
      (c) => `Sequence slot #${c.index + 1} belongs to ${U(c.wire)}.`,
      (c) => `The ${ORD[c.index]} wire you cut must be ${U(c.wire)}.`
    ],
    after: [
      (c) => `ORDER RULE: Cut ${U(c.wire)} immediately after ${U(c.prev)}.`,
      (c) => `${U(c.wire)} comes right after ${U(c.prev)} — nothing in between.`,
      (c) => `Once ${U(c.prev)} is cut, the very next wire is ${U(c.wire)}.`
    ],
    last: [
      (c) => `FINAL WIRE: ${U(c.wire)} is the last wire you cut.`,
      (c) => `Finish the sequence with ${U(c.wire)}.`
    ],
    conditional: [
      (c) => `If this bomb has ${c.wireCount} wires, the ${ORD_WORD[c.index]} cut is ${U(c.wire)}. Otherwise it is ${U(c.alt)}.`,
      (c) => `WIRING CHECK: ${c.wireCount}-wire bomb? Then cut #${c.index + 1} is ${U(c.wire)}. Any other model: ${U(c.alt)}.`
    ],
    count: [
      (c) => `SPECIFICATION: Exactly ${c.count} wires must be cut. Stop after the ${ORD_WORD[c.count - 1]}.`,
      (c) => `This model disarms after ${c.count} cuts. Cutting more detonates it.`
    ],
    rigged: [
      (c) => `DANGER: Never touch ${U(c.wire)} — instant detonation.`,
      (c) => `${U(c.wire)} is booby-trapped. Leave it alone.`
    ],
    notFirst: [
      (c) => `NOTE: ${U(c.wire)} is NOT the first cut.`,
      (c) => `Do not open with ${U(c.wire)}.`
    ]
  },
  hi: {
    first: [
      (c) => `PEHLA STEP: Sabse pehle ${U(c.wire)} wire kaato.`,
      (c) => `${U(c.wire)} se shuru karo. Pehle koi aur wire mat kaatna.`,
      (c) => `Main conduit: pehla cut ${U(c.wire)} ka hai.`
    ],
    position: [
      (c) => `STEP ${c.index + 1}: ${U(c.wire)} wire number ${c.index + 1} pe kaatna hai.`,
      (c) => `Sequence ka slot #${c.index + 1} ${U(c.wire)} ka hai.`,
      (c) => `Tumhara cut #${c.index + 1} ${U(c.wire)} hona chahiye.`
    ],
    after: [
      (c) => `ORDER RULE: ${U(c.prev)} ke turant baad ${U(c.wire)} kaato.`,
      (c) => `${U(c.wire)} seedha ${U(c.prev)} ke baad aata hai — beech mein kuch nahi.`,
      (c) => `${U(c.prev)} kat gaya? Toh agla wire ${U(c.wire)} hai.`
    ],
    last: [
      (c) => `AAKHRI WIRE: ${U(c.wire)} sabse last mein kaatna hai.`,
      (c) => `Sequence ${U(c.wire)} pe khatam karo.`
    ],
    conditional: [
      (c) => `Agar bomb mein ${c.wireCount} wires hain, toh cut #${c.index + 1} ${U(c.wire)} hai. Warna ${U(c.alt)}.`,
      (c) => `WIRING CHECK: ${c.wireCount}-wire bomb? Toh cut #${c.index + 1} ${U(c.wire)}. Koi aur model: ${U(c.alt)}.`
    ],
    count: [
      (c) => `SPEC: Theek ${c.count} wires kaatne hain. ${c.count} ke baad ruk jao.`,
      (c) => `Ye model ${c.count} cuts ke baad disarm hota hai. Zyada kaata toh BOOM.`
    ],
    rigged: [
      (c) => `KHATRA: ${U(c.wire)} ko haath mat lagana — turant dhamaka.`,
      (c) => `${U(c.wire)} booby-trapped hai. Usse chhod do.`
    ],
    notFirst: [
      (c) => `NOTE: ${U(c.wire)} pehla cut NAHI hai.`,
      (c) => `${U(c.wire)} se shuru mat karna.`
    ]
  }
};

const ROLE_TEXT = {
  en: {
    defuser: 'Share your manual out loud, cross-check with the squad, and cut the wires in the right order. Someone is lying!',
    engineer: 'You are the ENGINEER — a defuser with a one-time scanner. Scan one player to learn if their manual is TAMPERED. Use it wisely (and maybe keep your role secret).',
    saboteur: 'YOU ARE THE SABOTEUR! Talk the squad into a wrong cut, or stall until time runs out. Careful: if YOU cut a wrong wire yourself, the anti-tamper sensor exposes you and you lose.',
    fake: '🎭 YOUR FAKE RULE (say it convincingly): ',
    cover: '✅ Real rule you can share as cover: ',
    truth: (seq, rigged) => `Secret truth: the safe order is ${seq}. ${rigged} is rigged.`,
    partner: (names) => ` Your fellow saboteur: ${names}.`
  },
  hi: {
    defuser: 'Apna manual zor se padho, squad ke saath cross-check karo, aur sahi order mein wires kaato. Koi jhooth bol raha hai!',
    engineer: 'Tum ENGINEER ho — ek defuser jiske paas ek baar ka scanner hai. Kisi ek player ko scan karo aur pata karo ki uska manual TAMPERED hai ya nahi.',
    saboteur: 'TUM SABOTEUR HO! Squad ko galat wire katwao, ya time khatam hone tak uljhaao. Dhyan rahe: agar TUMNE khud galat wire kaata, toh anti-tamper sensor tumhe pakad lega aur tum haaroge.',
    fake: '🎭 TUMHARA FAKE RULE (confidence se bolo): ',
    cover: '✅ Asli rule jo cover ke liye bol sakte ho: ',
    truth: (seq, rigged) => `Secret sach: sahi order ${seq} hai. ${rigged} rigged hai.`,
    partner: (names) => ` Tumhara saathi saboteur: ${names}.`
  }
};

export function renderClue(clue, lang = 'en') {
  const set = (TEMPLATES[lang] || TEMPLATES.en)[clue.type];
  return set[clue.v % set.length](clue);
}

function makeClue(type, data, rng) {
  const clue = { type, ...data, v: Math.floor(rng() * 6) };
  clue.text = renderClue(clue, 'en');
  return clue;
}

export class RuleEngine {
  /**
   * @param {object} opts { rng, saboteurCount }
   */
  static generatePuzzle(playerCount = 4, wireCount = 4, opts = {}) {
    const rng = opts.rng || Math.random;
    const saboteurCount = Math.max(1, opts.saboteurCount || 1);
    const active = WIRE_COLORS.slice(0, Math.max(4, Math.min(5, wireCount)));
    const n = active.length;
    const cutsNeeded = n === 4 ? pick([2, 3], rng) : pick([3, 4], rng);
    const order = shuffle(active, rng);
    const seq = order.slice(0, cutsNeeded);
    const rigged = order[cutsNeeded];

    const trueClues = [];
    seq.forEach((wire, index) => {
      const options = ['position', 'conditional'];
      if (index === 0) options.push('first', 'first');
      if (index > 0) options.push('after', 'after');
      if (index === seq.length - 1 && index > 0) options.push('last');
      const type = pick(options, rng);

      if (type === 'first') trueClues.push(makeClue('first', { wire }, rng));
      else if (type === 'position') trueClues.push(makeClue('position', { wire, index }, rng));
      else if (type === 'after') trueClues.push(makeClue('after', { wire, prev: seq[index - 1] }, rng));
      else if (type === 'last') trueClues.push(makeClue('last', { wire }, rng));
      else {
        const alt = pick(active.filter(w => w !== wire), rng);
        if (rng() < 0.5) {
          trueClues.push(makeClue('conditional', { wire, index, wireCount: n, alt }, rng));
        } else {
          trueClues.push(makeClue('conditional', { wire: alt, index, wireCount: n === 4 ? 5 : 4, alt: wire }, rng));
        }
      }
    });

    trueClues.push(makeClue('count', { count: cutsNeeded }, rng));
    trueClues.push(makeClue('rigged', { wire: rigged }, rng));
    const notFirstCandidates = active.filter(w => w !== seq[0] && w !== rigged);
    if (notFirstCandidates.length && rng() < 0.6) {
      trueClues.push(makeClue('notFirst', { wire: pick(notFirstCandidates, rng) }, rng));
    }

    // One distinct lie per saboteur
    const fakeClues = [];
    const usedKinds = new Set();
    for (let attempt = 0; fakeClues.length < saboteurCount && attempt < 30; attempt++) {
      const f = RuleEngine.makeFakeClue(seq, rigged, active, cutsNeeded, rng);
      if (!usedKinds.has(f.type) || attempt > 20) {
        usedKinds.add(f.type);
        fakeClues.push(f);
      }
    }

    return {
      activeWires: active,
      safeCutSequence: seq,
      forbiddenWires: [rigged],
      cutsNeeded,
      trueClues,
      fakeClues,
      fakeClue: fakeClues[0],
      saboteurFakeClue: fakeClues[0].text
    };
  }

  static makeFakeClue(seq, rigged, active, count, rng = Math.random) {
    const liars = [
      () => makeClue('first', { wire: pick([rigged, seq[1]], rng) }, rng),
      () => makeClue('after', { wire: seq[0], prev: seq[1] }, rng),
      () => makeClue('rigged', { wire: seq[0] }, rng),
      () => makeClue('position', { wire: rigged, index: Math.min(1, seq.length - 1) }, rng),
      () => makeClue('last', { wire: pick(active.filter(w => w !== seq[seq.length - 1]), rng) }, rng),
      () => makeClue('count', { count: count === 2 ? 3 : count - 1 }, rng)
    ];
    return pick(liars, rng)();
  }

  static solveNext(clues, cutSoFar, wireCount) {
    const i = cutSoFar.length;
    const count = clues.find(c => c.type === 'count');
    for (const c of clues) {
      if (c.type === 'first' && i === 0) return c.wire;
      if (c.type === 'position' && c.index === i) return c.wire;
      if (c.type === 'after' && i > 0 && cutSoFar[i - 1] === c.prev) return c.wire;
      if (c.type === 'conditional' && c.index === i) return c.wireCount === wireCount ? c.wire : c.alt;
      if (c.type === 'last' && count && i === count.count - 1) return c.wire;
    }
    return null;
  }

  static isTrue(c, puzzle) {
    const seq = puzzle.safeCutSequence;
    const n = puzzle.activeWires.length;
    switch (c.type) {
      case 'first': return seq[0] === c.wire;
      case 'position': return seq[c.index] === c.wire;
      case 'after': { const i = seq.indexOf(c.prev); return i >= 0 && seq[i + 1] === c.wire; }
      case 'last': return seq[seq.length - 1] === c.wire;
      case 'conditional': return seq[c.index] === (c.wireCount === n ? c.wire : c.alt);
      case 'count': return seq.length === c.count;
      case 'rigged': return !seq.includes(c.wire);
      case 'notFirst': return seq[0] !== c.wire;
      default: return false;
    }
  }

  static solveAll(clues, wireCount) {
    const count = clues.find(c => c.type === 'count');
    if (!count) return null;
    const seq = [];
    while (seq.length < count.count) {
      const next = RuleEngine.solveNext(clues, seq, wireCount);
      if (!next) return null;
      seq.push(next);
    }
    return seq;
  }

  /**
   * Distribute clues so the defusers TOGETHER always hold every true clue,
   * and each defuser holds at least 2.
   * @param {Array} players  [{ id, name, lang }]
   * @param {string[]|string} saboteurIds
   * @param {object} opts { engineerId }
   */
  static assignPlayerClues(players, puzzle, saboteurIds, opts = {}) {
    const sabIds = Array.isArray(saboteurIds) ? saboteurIds : [saboteurIds];
    const out = {};
    const defusers = shuffle(players.filter(p => !sabIds.includes(p.id)));
    const pool = shuffle(puzzle.trueClues);
    const langOf = (p) => (LANGS.includes(p.lang) ? p.lang : 'en');

    const buckets = defusers.map(() => []);
    if (buckets.length > 0) {
      pool.forEach((clue, i) => buckets[i % buckets.length].push(clue));
      buckets.forEach((bucket, idx) => {
        let k = idx;
        while (bucket.length < Math.min(2, pool.length)) {
          const cand = pool[k % pool.length];
          if (!bucket.includes(cand)) bucket.push(cand);
          k++;
        }
      });
    }

    defusers.forEach((d, idx) => {
      const lang = langOf(d);
      const isEngineer = d.id === opts.engineerId;
      out[d.id] = {
        role: isEngineer ? 'engineer' : 'defuser',
        isSaboteur: false,
        isEngineer,
        clueObjects: buckets[idx],
        sayClues: buckets[idx].map(c => c.text),
        clues: buckets[idx].map(c => renderClue(c, lang)),
        objective: ROLE_TEXT[lang][isEngineer ? 'engineer' : 'defuser']
      };
    });

    const cover = puzzle.trueClues.find(c => c.type === 'rigged' || c.type === 'notFirst');
    const seqText = puzzle.safeCutSequence.map(U).join(' ➔ ');
    sabIds.forEach((id, i) => {
      const player = players.find(p => p.id === id);
      const lang = player ? langOf(player) : 'en';
      const T = ROLE_TEXT[lang];
      const fake = puzzle.fakeClues[i] || puzzle.fakeClues[0];
      const partners = players.filter(p => sabIds.includes(p.id) && p.id !== id).map(p => p.name);
      out[id] = {
        role: 'saboteur',
        isSaboteur: true,
        isEngineer: false,
        clueObjects: [fake, cover].filter(Boolean),
        sayClues: [fake.text, cover && cover.text].filter(Boolean),
        clues: [
          T.fake + renderClue(fake, lang),
          cover ? T.cover + renderClue(cover, lang) : null
        ].filter(Boolean),
        objective: T.saboteur,
        truthIntel: T.truth(seqText, U(puzzle.forbiddenWires[0])) + (partners.length ? T.partner(partners.join(', ')) : '')
      };
    });

    return out;
  }
}
