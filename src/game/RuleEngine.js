/**
 * RuleEngine for DEFUSE: SABOTEUR
 * Generates solvable bomb puzzles for defusers, and plausible
 * conflicting fake clues for the Saboteur.
 */

export const WIRE_COLORS = ['red', 'blue', 'green', 'yellow', 'purple'];

/** Unbiased Fisher-Yates shuffle (returns a new array). */
export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export class RuleEngine {
  /**
   * Generates a bomb puzzle specification:
   * - activeWires: 4 or 5 wires present on the bomb
   * - safeCutSequence: exact ordered sequence of wires that MUST be cut to defuse
   * - forbiddenWires: wires that immediately trigger an explosion if cut
   * - trueClues: true clues distributed among defusers
   * - saboteurFakeClue: a plausible-looking clue that leads to failure
   */
  static generatePuzzle(playerCount = 4, wireCount = 4) {
    const active = WIRE_COLORS.slice(0, Math.max(2, Math.min(wireCount, WIRE_COLORS.length)));

    const shuffled = shuffle(active);
    const cutsNeeded = Math.min(3, active.length - 1);
    const safeCutSequence = shuffled.slice(0, cutsNeeded);
    const remainingWires = active.filter(w => !safeCutSequence.includes(w));
    const forbiddenWire = remainingWires[0];

    const [firstWire, secondWire, thirdWire] = safeCutSequence;
    const trueClues = [];

    trueClues.push({
      text: `FIRST STEP: Cut the ${firstWire.toUpperCase()} wire before cutting any other wire.`,
      type: 'sequence_start',
      wire: firstWire
    });

    if (secondWire) {
      trueClues.push({
        text: `ORDER RULE: The ${secondWire.toUpperCase()} wire must be cut immediately AFTER the ${firstWire.toUpperCase()} wire.`,
        type: 'relative_order',
        wire: secondWire
      });
    }

    trueClues.push({
      text: `DANGER RULE: Do NOT cut the ${forbiddenWire.toUpperCase()} wire! It is rigged with an instant detonator.`,
      type: 'forbidden',
      wire: forbiddenWire
    });

    trueClues.push({
      text: `SPECIFICATION: Exactly ${safeCutSequence.length} wires must be cut to disarm the bomb. Cutting one more triggers detonation.`,
      type: 'cut_count',
      count: safeCutSequence.length
    });

    if (thirdWire) {
      trueClues.push({
        text: `FINAL WIRE: The ${thirdWire.toUpperCase()} wire is the final disarming wire.`,
        type: 'sequence_end',
        wire: thirdWire
      });
    }

    const fakeClues = [
      `OVERRIDE CODE: Disregard standard manual. The ${forbiddenWire.toUpperCase()} wire MUST be cut first to bypass primary ignition.`,
      `URGENT PROTOCOL: Never cut ${firstWire.toUpperCase()}! Cutting it destabilizes the core.`,
      secondWire
        ? `EMERGENCY DIRECTIVE: Cut ${secondWire.toUpperCase()} first, then ${firstWire.toUpperCase()}.`
        : `EMERGENCY: Cut ${forbiddenWire.toUpperCase()} wire immediately.`
    ];

    return {
      activeWires: active,
      safeCutSequence,
      forbiddenWires: [forbiddenWire],
      cutsNeeded: safeCutSequence.length,
      trueClues,
      saboteurFakeClue: fakeClues[Math.floor(Math.random() * fakeClues.length)]
    };
  }

  /**
   * Distribute clues so that the defusers TOGETHER always hold every true clue
   * (guaranteeing solvability), while each defuser holds at least 2 clues.
   */
  static assignPlayerClues(players, puzzle, saboteurId) {
    const playerAssignments = {};
    const defusers = shuffle(players.filter(p => p.id !== saboteurId));
    const pool = shuffle(puzzle.trueClues).map(c => c.text);

    const buckets = defusers.map(() => []);
    if (buckets.length > 0) {
      // Round-robin every clue so the union covers the full manual
      pool.forEach((clue, i) => buckets[i % buckets.length].push(clue));
      // Top up anyone with fewer than 2 clues (overlap encourages cross-checking)
      buckets.forEach((bucket, idx) => {
        let k = idx;
        while (bucket.length < Math.min(2, pool.length)) {
          const candidate = pool[k % pool.length];
          if (!bucket.includes(candidate)) bucket.push(candidate);
          k++;
        }
      });
    }

    defusers.forEach((defuser, idx) => {
      playerAssignments[defuser.id] = {
        role: 'defuser',
        isSaboteur: false,
        clues: buckets[idx],
        objective: 'Communicate with your team, cross-check rules, and defuse the bomb before time runs out!'
      };
    });

    playerAssignments[saboteurId] = {
      role: 'saboteur',
      isSaboteur: true,
      clues: [`SECRET SABOTEUR INTEL: ${puzzle.saboteurFakeClue}`],
      objective: 'YOU ARE THE SABOTEUR! Convince the team to cut the wrong wire or stall until the timer hits 0. Do NOT get caught!',
      truthIntel: `(Secret Intel: The forbidden wire is ${puzzle.forbiddenWires.join(', ').toUpperCase()} — cutting it blows them up!)`
    };

    return playerAssignments;
  }
}
