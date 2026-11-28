import assert from 'assert';
import { RuleEngine } from '../src/game/RuleEngine.js';
import { GameManager } from '../src/game/GameManager.js';
import { cleanName, cleanAvatar, cleanCode, cleanChat } from '../src/utils/validate.js';

console.log('🧪 DEFUSE: SABOTEUR unit tests');

// 1. Puzzle invariants + the true clues alone always solve the bomb
const fakeTypes = new Set();
for (let run = 0; run < 1000; run++) {
  for (const wires of [4, 5]) {
    const p = RuleEngine.generatePuzzle(4, wires);
    assert.equal(p.activeWires.length, wires);
    assert.ok(p.cutsNeeded >= 2 && p.cutsNeeded <= wires - 1);
    assert.equal(new Set(p.safeCutSequence).size, p.cutsNeeded, 'no repeated wires');
    assert.ok(!p.safeCutSequence.includes(p.forbiddenWires[0]), 'rigged wire not in sequence');
    assert.deepEqual(RuleEngine.solveAll(p.trueClues, wires), p.safeCutSequence, 'true clues solve the bomb');
    p.trueClues.forEach(c => assert.ok(RuleEngine.isTrue(c, p), `true clue is true: ${c.text}`));
    assert.ok(!RuleEngine.isTrue(p.fakeClue, p), `fake clue is false: ${p.fakeClue.text}`);
    fakeTypes.add(p.fakeClue.type);
  }
}
assert.ok(fakeTypes.size >= 5, 'variety of fake clue types');
console.log(`✓ 2000 puzzles valid & solvable; ${fakeTypes.size} kinds of fake rules`);

// 2. Defusers together always hold enough clues, for every squad size
for (let size = 2; size <= 10; size++) {
  for (let run = 0; run < 60; run++) {
    const wires = 4 + (run % 2);
    const puzzle = RuleEngine.generatePuzzle(size, wires);
    const players = Array.from({ length: size }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
    const sab = players[run % size].id;
    const a = RuleEngine.assignPlayerClues(players, puzzle, sab);
    assert.equal(a[sab].isSaboteur, true);
    const held = [];
    players.filter(p => p.id !== sab).forEach(p => {
      assert.ok(a[p.id].clues.length >= 2, 'each defuser gets 2+ clues');
      held.push(...a[p.id].clueObjects);
    });
    assert.deepEqual(RuleEngine.solveAll(held, wires), puzzle.safeCutSequence, `squad of ${size} can solve`);
  }
}
console.log('✓ Every squad size (2-10) can always solve the bomb');

// 3. Rooms & matchmaking
const gm = new GameManager();
const room = gm.createRoom('host1', 'Commander', '🦊');
assert.equal(room.code.length, 4);
assert.equal(room.players.size, 1);
assert.ok(room.isPublic);
const priv = gm.createRoom('host2', 'Ghost', '👤', false);
assert.ok(!priv.isPublic);
assert.equal(gm.findAvailablePublicRoom().code, room.code);
assert.equal(gm.getPublicRooms().length, 1);
assert.equal(gm.findPlayerRoom('host1'), room);

gm.joinRoom(room, 'p2', 'Bob', '🤖');
room.updateSettings({ roundDuration: 'abc', wireCount: 99 });
assert.equal(room.settings.roundDuration, 45, 'NaN duration ignored');
assert.equal(room.settings.wireCount, 5, 'wire count clamped');

// Leaving mid-match must not crash (io is null here) and should end the match
assert.ok(room.startBriefing());
room.clearTimers();
room.startGame();
const res = gm.removePlayer('p2');
// (if p2 was the saboteur the defusers win, otherwise the match aborts)
assert.equal(res.deleted, false);
assert.equal(room.state, 'ENDED');
assert.equal(room.timerInterval, null, 'timers cleared on end');
gm.removePlayer('host1');
assert.equal(gm.getRoom(room.code), null, 'empty room deleted');
gm.removeRoom(priv.code);
console.log('✓ Room lifecycle, settings validation and mid-match leave');

// 3b. Bots: fill lobby, get replaced by humans, room dies with last human
const g2 = new GameManager();
const br = g2.createRoom('h', 'Host', '🦊');
for (let i = 0; i < 12; i++) br.addBot();
assert.equal(br.players.size, 10, 'bots fill to max');
assert.ok(br.hasRoomForHuman(), 'full-of-bots room still accepts humans');
assert.ok(g2.joinRoom(br, 'human2', 'Real', '🤖'));
assert.equal(br.humanCount(), 2);
assert.equal(br.players.size, 10, 'a bot was replaced');
g2.removePlayer('h');
assert.equal(br.hostId, 'human2', 'host passes to a human, never a bot');
g2.removePlayer('human2');
assert.equal(g2.getRoom(br.code), null, 'bot-only room deleted');
console.log('✓ Bots fill lobbies and make way for real players');

// 3c. Anti-tamper: saboteur cutting a wrong wire loses
const g3 = new GameManager();
const ar = g3.createRoom('s1', 'A', '🦊');
g3.joinRoom(ar, 's2', 'B', '🤖');
ar.startBriefing(); ar.clearTimers(); ar.startGame(); ar.clearTimers();
const wrong = ar.puzzle.forbiddenWires[0];
ar.cutWire(ar.saboteurId, wrong);
assert.equal(ar.result, 'DEFUSED', 'saboteur caught by anti-tamper');
console.log('✓ Saboteur cannot win by cutting the rigged wire themselves');

// 3d. Capacity guard refuses new rooms when full
const { config } = await import('../src/config.js');
const g4 = new GameManager();
const saved = config.limits.maxRooms;
config.limits.maxRooms = 2;
g4.createRoom('c1', 'A', '🦊'); g4.createRoom('c2', 'B', '🦊');
assert.ok(g4.capacityError(), 'capacity error at room limit');
config.limits.maxRooms = saved;
assert.equal(g4.capacityError(), null);
console.log('✓ Overload protection');

// 4. Input sanitisation
assert.equal(cleanName('  <b>Evil</b>‮  '), '<b>Evil</b>');
assert.ok(cleanName(42).startsWith('Agent_'));
assert.equal(cleanName('x'.repeat(50)).length, 16);
assert.equal(cleanAvatar('💩'), '🦊');
assert.equal(cleanCode('ab-c1zz'), 'ABC1');
assert.equal(cleanChat({}), '');
console.log('✓ Input sanitisation');

console.log('🎉 ALL UNIT TESTS PASSED');
