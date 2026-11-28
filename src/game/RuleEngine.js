/**
 * RuleEngine for DEFUSE: SABOTEUR
 *
 * Every puzzle is an ordered "safe cut sequence". Defusers receive true clues
 * that, combined, always pin down the whole sequence. The Saboteur receives a
 * fake clue written with the SAME templates as real ones, so it can only be
 * caught by cross-checking and reading people — not by its wording.
 *
 * Clues are structured ({ type, ...data, text }) so the server (bots, tests)
 * can reason about them; players only ever see `text`.
 */

export const WIRE_COLORS = ['red', 'blue', 'green', 'yellow', 'purple'];

const ORD = ['1st', '2nd', '3rd', '4th', '5th'];
const ORD_WORD = ['first', 'second', 'third', 'fourth', 'fifth'];
const U = (w) => w.toUpperCase();

export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// Several phrasings per rule type keep rounds feeling fresh.
const TEMPLATES = {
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
};

function makeClue(type, data) {
  const clue = { type, ...data };
  clue.text = pick(TEMPLATES[type])(clue);
  return clue;
}

export class RuleEngine {
  static generatePuzzle(playerCount = 4, wireCount = 4) {
    const active = WIRE_COLORS.slice(0, Math.max(4, Math.min(5, wireCount)));
    const n = active.length;
    // 4 wires -> 2 or 3 cuts; 5 wires -> 3 or 4 cuts
    const cutsNeeded = n === 4 ? pick([2, 3]) : pick([3, 4]);
    const order = shuffle(active);
    const seq = order.slice(0, cutsNeeded);
    const unused = order.slice(cutsNeeded);
    const rigged = unused[0];

    const trueClues = [];

    // Pin every step of the sequence with one clue (each relies only on earlier steps)
    seq.forEach((wire, index) => {
      const options = ['position', 'conditional'];
      if (index === 0) options.push('first', 'first');
      if (index > 0) options.push('after', 'after');
      if (index === seq.length - 1 && index > 0) options.push('last');
      const type = pick(options);

      if (type === 'first') trueClues.push(makeClue('first', { wire }));
      else if (type === 'position') trueClues.push(makeClue('position', { wire, index }));
      else if (type === 'after') trueClues.push(makeClue('after', { wire, prev: seq[index - 1] }));
      else if (type === 'last') trueClues.push(makeClue('last', { wire }));
      else {
        const alt = pick(active.filter(w => w !== wire));
        const otherCount = n === 4 ? 5 : 4;
        // Real model first or as the "other" branch, so the true branch isn't always first
        if (Math.random() < 0.5) {
          trueClues.push(makeClue('conditional', { wire, index, wireCount: n, alt }));
        } else {
          const c = makeClue('conditional', { wire: alt, index, wireCount: otherCount, alt: wire });
          c.resolvesTo = wire;
          trueClues.push(c);
        }
      }
    });

    trueClues.push(makeClue('count', { count: cutsNeeded }));
    trueClues.push(makeClue('rigged', { wire: rigged }));
    const notFirstCandidates = active.filter(w => w !== seq[0] && w !== rigged);
    if (notFirstCandidates.length && Math.random() < 0.6) {
      trueClues.push(makeClue('notFirst', { wire: pick(notFirstCandidates) }));
    }

    const fakeClue = RuleEngine.makeFakeClue(seq, rigged, active, cutsNeeded);

    return {
      activeWires: active,
      safeCutSequence: seq,
      forbiddenWires: [rigged],
      cutsNeeded,
      trueClues,
      fakeClue,
      saboteurFakeClue: fakeClue.text
    };
  }

  /** A believable lie using the same phrasing as real clues. */
  static makeFakeClue(seq, rigged, active, count) {
    const liars = [
      () => makeClue('first', { wire: pick([rigged, seq[1]]) }),
      () => makeClue('after', { wire: seq[0], prev: seq[1] }),
      () => makeClue('rigged', { wire: seq[0] }),
      () => makeClue('position', { wire: rigged, index: Math.min(1, seq.length - 1) }),
      () => makeClue('last', { wire: pick(active.filter(w => w !== seq[seq.length - 1])) }),
      () => makeClue('count', { count: count === 2 ? 3 : count - 1 })
    ];
    return pick(liars)();
  }

  /**
   * Given clues, the wires cut so far and the bomb's wire count, return the next
   * safe wire if these clues determine it, otherwise null.
   */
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

  /** Is this clue's claim true for the given puzzle? */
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

  /** Solve the full sequence from a clue set (null if not fully determined). */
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
   */
  static assignPlayerClues(players, puzzle, saboteurId) {
    const out = {};
    const defusers = shuffle(players.filter(p => p.id !== saboteurId));
    const pool = shuffle(puzzle.trueClues);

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
      out[d.id] = {
        role: 'defuser',
        isSaboteur: false,
        clueObjects: buckets[idx],
        clues: buckets[idx].map(c => c.text),
        objective: 'Share your manual out loud, cross-check with the squad, and cut the wires in the right order. One of you is lying!'
      };
    });

    // Saboteur: the fake rule + one harmless real rule so they blend in
    const cover = puzzle.trueClues.find(c => c.type === 'rigged' || c.type === 'notFirst');
    const seqText = puzzle.safeCutSequence.map(U).join(' ➔ ');
    out[saboteurId] = {
      role: 'saboteur',
      isSaboteur: true,
      clueObjects: [puzzle.fakeClue, cover].filter(Boolean),
      sayClues: [puzzle.fakeClue.text, cover && cover.text].filter(Boolean),
      clues: [
        `🎭 YOUR FAKE RULE (say it convincingly): ${puzzle.fakeClue.text}`,
        cover ? `✅ Real rule you can share as cover: ${cover.text}` : null
      ].filter(Boolean),
      objective: 'YOU ARE THE SABOTEUR! Talk the squad into a wrong cut, or stall until time runs out. Careful: if YOU cut a wrong wire yourself, the anti-tamper sensor exposes you and you lose.',
      truthIntel: `Secret truth: the safe order is ${seqText}. ${U(puzzle.forbiddenWires[0])} is rigged.`
    };

    return out;
  }
}
