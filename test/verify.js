import assert from 'assert';
import { RuleEngine, seededRng, renderClue } from '../src/game/RuleEngine.js';
import { analytics } from '../src/analytics.js';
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

// 3e. Daily bomb is identical for everyone on the same day
const d1 = RuleEngine.generatePuzzle(4, 5, { rng: seededRng('daily-2026-01-01') });
const d2 = RuleEngine.generatePuzzle(4, 5, { rng: seededRng('daily-2026-01-01') });
const d3 = RuleEngine.generatePuzzle(4, 5, { rng: seededRng('daily-2026-01-02') });
assert.deepEqual(d1.safeCutSequence, d2.safeCutSequence);
assert.deepEqual(d1.trueClues.map(c => c.text), d2.trueClues.map(c => c.text));
assert.ok(JSON.stringify(d1.trueClues) !== JSON.stringify(d3.trueClues), 'different day, different bomb');
const g5 = new GameManager();
const daily = g5.createPracticeRoom('dh', 'Human', '🦊', { mode: 'daily' });
for (let i = 0; i < 20; i++) {
  daily.state = 'LOBBY';
  daily.startBriefing(); daily.clearTimers();
  assert.ok(!daily.isSaboteur('dh'), 'human is never the saboteur in the daily bomb');
}
g5.removePlayer('dh');
console.log('✓ Daily bomb is seeded per day and the human always defends');

// 3f. Hinglish clues render and keep wire names
const hp = RuleEngine.generatePuzzle(4, 4);
hp.trueClues.forEach(c => {
  const t = renderClue(c, 'hi');
  assert.ok(t.length > 10 && t !== c.text, 'hinglish text differs');
  if (c.wire) assert.ok(t.includes(c.wire.toUpperCase()), 'wire name kept');
});
const hiAssign = RuleEngine.assignPlayerClues([{ id: 'a', lang: 'hi' }, { id: 'b', lang: 'en' }, { id: 'c', lang: 'en' }], hp, 'c');
const aOrB = ['a', 'b'].map(id => hiAssign[id].clues.join(' '));
assert.ok(hiAssign.c.objective.startsWith('Talk the squad'), 'english saboteur text');
console.log('✓ Hinglish clue language');

// 3g. Double saboteurs (7+ players) and the Engineer scanner (5+ players)
const g6 = new GameManager();
const big = g6.createRoom('bh', 'Host', '🦊');
for (let i = 0; i < 7; i++) big.addBot();
big.updateSettings({ saboteurCount: 2, engineer: true });
big.startBriefing(); big.clearTimers();
assert.equal(big.saboteurIds.length, 2, 'two saboteurs');
assert.notEqual(big.puzzle.fakeClues[0].text, big.puzzle.fakeClues[1].text, 'distinct lies');
assert.ok(big.engineerId && !big.isSaboteur(big.engineerId), 'engineer is a defuser');
assert.ok(big.playerAssignments[big.saboteurIds[0]].truthIntel.includes('saboteur'), 'saboteurs know each other');
big.startGame(); big.clearTimers();
const scan = big.scanPlayer(big.engineerId, big.saboteurIds[0]);
assert.equal(scan.tampered, true, 'scanner detects saboteur');
assert.equal(big.scanPlayer(big.engineerId, big.saboteurIds[1]), null, 'scanner is single use');
g6.removePlayer('bh');
console.log('✓ Double saboteurs and Engineer scanner');

// 3h. Quick Play rooms auto-start with bots
const g7 = new GameManager();
const quick = g7.createRoom('qh', 'Solo', '🦊', true, { mode: 'quick' });
quick.scheduleAutoStart(10);
await new Promise(r => setTimeout(r, 60));
assert.equal(quick.state, 'BRIEFING', 'auto-started');
assert.equal(quick.players.size, 4, 'filled with bots');
g7.removePlayer('qh');
console.log('✓ Quick Play auto-start fills seats with bots');

// 3i. Analytics
analytics.identify('s1', { pid: 'abcdef123456', firstSeen: '2020-01-01' });
analytics.identify('s2', { pid: 'zzzzzz999999', firstSeen: new Date().toISOString().slice(0, 10) });
analytics.identify('s3', { pid: 'bad id!' });
analytics.event('s1', 'share_result');
analytics.event('s1', 'not_allowed');
const sum = analytics.summary().days[0];
assert.ok(sum.uniquePlayers >= 2 && sum.returningPlayers >= 1 && sum.newPlayers >= 1);
assert.equal(sum.events.share_result, 1);
assert.ok(!('not_allowed' in sum.events));
console.log('✓ Analytics');

// 4. Input sanitisation
assert.equal(cleanName('  <b>Evil</b>‮  '), '<b>Evil</b>');
assert.ok(cleanName(42).startsWith('Agent_'));
assert.equal(cleanName('x'.repeat(50)).length, 16);
assert.equal(cleanAvatar('💩'), '🦊');
assert.equal(cleanCode('ab-c1zz'), 'ABC1');
assert.equal(cleanChat({}), '');
console.log('✓ Input sanitisation');

console.log('🎉 ALL UNIT TESTS PASSED');
