import assert from 'assert';
import { RuleEngine } from '../src/game/RuleEngine.js';
import { GameManager } from '../src/game/GameManager.js';
import { cleanName, cleanAvatar, cleanCode, cleanChat } from '../src/utils/validate.js';

console.log('🧪 DEFUSE: SABOTEUR unit tests');

// 1. Puzzle invariants (many random runs)
for (let run = 0; run < 500; run++) {
  for (const wires of [4, 5]) {
    const p = RuleEngine.generatePuzzle(4, wires);
    assert.equal(p.activeWires.length, wires);
    assert.equal(p.safeCutSequence.length, 3);
    assert.equal(new Set(p.safeCutSequence).size, 3, 'sequence must not repeat wires');
    assert.equal(p.forbiddenWires.length, 1);
    assert.ok(!p.safeCutSequence.includes(p.forbiddenWires[0]), 'forbidden wire cannot be in safe sequence');
  }
}
console.log('✓ Puzzle invariants hold over 1000 puzzles');

// 2. Solvability: defusers together must hold every true clue, for every squad size
for (let size = 2; size <= 10; size++) {
  for (let run = 0; run < 50; run++) {
    const puzzle = RuleEngine.generatePuzzle(size, 4 + (run % 2));
    const players = Array.from({ length: size }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
    const sab = players[run % size].id;
    const a = RuleEngine.assignPlayerClues(players, puzzle, sab);

    assert.equal(a[sab].isSaboteur, true);
    const held = new Set();
    players.filter(p => p.id !== sab).forEach(p => {
      assert.equal(a[p.id].role, 'defuser');
      assert.ok(a[p.id].clues.length >= 2, 'each defuser gets 2+ clues');
      a[p.id].clues.forEach(c => held.add(c));
    });
    puzzle.trueClues.forEach(c => assert.ok(held.has(c.text), `squad of ${size} missing clue: ${c.type}`));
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
assert.equal(res.deleted, false);
assert.equal(room.state, 'ENDED');
assert.equal(room.timerInterval, null, 'timers cleared on end');
gm.removePlayer('host1');
assert.equal(gm.getRoom(room.code), null, 'empty room deleted');
gm.removeRoom(priv.code);
console.log('✓ Room lifecycle, settings validation and mid-match leave');

// 4. Input sanitisation
assert.equal(cleanName('  <b>Evil</b>‮  '), '<b>Evil</b>');
assert.ok(cleanName(42).startsWith('Agent_'));
assert.equal(cleanName('x'.repeat(50)).length, 16);
assert.equal(cleanAvatar('💩'), '🦊');
assert.equal(cleanCode('ab-c1zz'), 'ABC1');
assert.equal(cleanChat({}), '');
console.log('✓ Input sanitisation');

console.log('🎉 ALL UNIT TESTS PASSED');
