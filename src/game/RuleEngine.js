/**
 * RuleEngine for Tick-Tick Sabotage
 * Generates mathematically solvable bomb puzzles for defusers,
 * and subtly crafted conflicting fake clues for the Saboteur.
 */

const WIRE_COLORS = ['red', 'blue', 'green', 'yellow', 'purple'];

export class RuleEngine {
  /**
   * Generates a bomb puzzle specification:
   * - activeWires: 4 or 5 wires present on the bomb
   * - safeCutSequence: exact ordered sequence of wires that MUST be cut to defuse
   * - forbiddenWires: wires that will immediately trigger an explosion if cut
   * - defuserClues: an array of true clues distributed among defusers
   * - saboteurClue: a plausible-looking clue that leads to failure
   */
  static generatePuzzle(playerCount = 4, wireCount = 4) {
    const active = WIRE_COLORS.slice(0, Math.min(wireCount, WIRE_COLORS.length));
    
    // Shuffle active wires to pick cut sequence (e.g., 2 or 3 wires must be cut in order)
    const shuffled = [...active].sort(() => Math.random() - 0.5);
    const cutsNeeded = Math.min(3, active.length - 1); // 2 to 3 wires to cut
    const safeCutSequence = shuffled.slice(0, cutsNeeded);
    const remainingWires = active.filter(w => !safeCutSequence.includes(w));
    
    // Choose at least one wire as "NEVER CUT" (forbidden)
    const forbiddenWire = remainingWires[0] || active[active.length - 1];

    // Build true clue fragments
    const trueClues = [];

    // Clue 1: Explicit safe start or order
    const firstWire = safeCutSequence[0];
    const secondWire = safeCutSequence[1];
    trueClues.push({
      text: `FIRST STEP: Cut the ${firstWire.toUpperCase()} wire before cutting any other wire.`,
      type: 'sequence_start',
      wire: firstWire
    });

    // Clue 2: Relative order
    if (secondWire) {
      trueClues.push({
        text: `ORDER RULE: The ${secondWire.toUpperCase()} wire must be cut immediately AFTER the ${firstWire.toUpperCase()} wire.`,
        type: 'relative_order',
        wire: secondWire
      });
    }

    // Clue 3: Forbidden wire rule
    trueClues.push({
      text: `DANGER RULE: Do NOT cut the ${forbiddenWire.toUpperCase()} wire! It is rigged with an instant detonator.`,
      type: 'forbidden',
      wire: forbiddenWire
    });

    // Clue 4: Total cuts needed
    trueClues.push({
      text: `SPECIFICATION: Exactly ${safeCutSequence.length} wires must be cut to disarm the bomb. Cutting a ${safeCutSequence.length + 1}th wire triggers detonation.`,
      type: 'cut_count',
      count: safeCutSequence.length
    });

    // Clue 5 (if 3 wires needed or extra clue):
    if (safeCutSequence[2]) {
      const thirdWire = safeCutSequence[2];
      trueClues.push({
        text: `FINAL WIRE: The ${thirdWire.toUpperCase()} wire is the final disarming wire.`,
        type: 'sequence_end',
        wire: thirdWire
      });
    }

    // Generate SABOTEUR FAKE CLUES:
    // A fake clue looks authentic, but contradicts the real rules:
    // e.g., tells them the forbidden wire is safe to cut, or inverts the order.
    const fakeClues = [
      `OVERRIDE CODE: Disregard standard manual. The ${forbiddenWire.toUpperCase()} wire MUST be cut first to bypass primary ignition.`,
      `URGENT PROTOCOL: Never cut ${firstWire.toUpperCase()}! Cutting it destabilizes the core.`,
      secondWire ? `EMERGENCY DIRECTIVE: Cut ${secondWire.toUpperCase()} first, then ${firstWire.toUpperCase()}.` : `EMERGENCY: Cut ${forbiddenWire.toUpperCase()} wire immediately.`
    ];

    const saboteurFakeClue = fakeClues[Math.floor(Math.random() * fakeClues.length)];

    return {
      activeWires: active,
      safeCutSequence,
      forbiddenWires: [forbiddenWire],
      cutsNeeded: safeCutSequence.length,
      trueClues,
      saboteurFakeClue
    };
  }

  /**
   * Distribute clues to players
   */
  static assignPlayerClues(players, puzzle, saboteurId) {
    const playerAssignments = {};
    const defusers = players.filter(p => p.id !== saboteurId);

    // Shuffle true clues so each defuser gets a piece of the puzzle
    const cluesPool = [...puzzle.trueClues];
    
    // Ensure every defuser gets at least 1 clue, repeat/wrap if needed
    defusers.forEach((defuser, idx) => {
      const clue1 = cluesPool[idx % cluesPool.length];
      const clue2 = cluesPool[(idx + 1) % cluesPool.length];
      
      playerAssignments[defuser.id] = {
        role: 'defuser',
        isSaboteur: false,
        clues: [clue1.text, clue2 && clue2 !== clue1 ? clue2.text : null].filter(Boolean),
        objective: 'Communicate with your team, cross-check rules, and defuse the bomb before time runs out!'
      };
    });

    // Saboteur gets the saboteur card
    playerAssignments[saboteurId] = {
      role: 'saboteur',
      isSaboteur: true,
      clues: [
        `SECRET SABOTEUR INTEL: ${puzzle.saboteurFakeClue}`
      ],
      objective: 'YOU ARE THE SABOTEUR! Convince the team to cut the wrong wire or stall until the timer hits 0. Do NOT get caught!',
      truthIntel: `(Secret Intel: The forbidden wire is ${puzzle.forbiddenWires.join(', ').toUpperCase()} and cutting it will blow them up!)`
    };

    return playerAssignments;
  }
}
