import { RuleEngine } from '../src/game/RuleEngine.js';
import { GameManager } from '../src/game/GameManager.js';

console.log('🧪 Starting Tick-Tick Sabotage Unit & Integrity Tests...');

// 1. Test RuleEngine
const puzzle = RuleEngine.generatePuzzle(4, 4);
console.log('✓ Puzzle generated:');
console.log('  Active Wires:', puzzle.activeWires);
console.log('  Safe Cut Sequence:', puzzle.safeCutSequence);
console.log('  Forbidden Wires:', puzzle.forbiddenWires);
console.log('  True Clues Count:', puzzle.trueClues.length);
console.log('  Saboteur Fake Clue:', puzzle.saboteurFakeClue);

if (!puzzle.safeCutSequence || puzzle.safeCutSequence.length < 2) {
  throw new Error('Puzzle generation failed: safeCutSequence too short');
}
if (!puzzle.forbiddenWires || puzzle.forbiddenWires.length < 1) {
  throw new Error('Puzzle generation failed: missing forbidden wire');
}

// 2. Test Clue Distribution
const mockPlayers = [
  { id: 'p1', name: 'Alice' },
  { id: 'p2', name: 'Bob' },
  { id: 'p3', name: 'Charlie' },
  { id: 'p4', name: 'Dave' }
];
const assignments = RuleEngine.assignPlayerClues(mockPlayers, puzzle, 'p2');
console.log('✓ Clue distribution verified:');
console.log('  Player 1 (Defuser):', assignments['p1'].role, assignments['p1'].clues.length, 'clues');
console.log('  Player 2 (Saboteur):', assignments['p2'].role, assignments['p2'].isSaboteur);

if (assignments['p2'].role !== 'saboteur' || !assignments['p2'].isSaboteur) {
  throw new Error('Saboteur role assignment failed');
}
if (assignments['p1'].role !== 'defuser' || assignments['p1'].isSaboteur) {
  throw new Error('Defuser role assignment failed');
}

// 3. Test GameManager Room Creation
const gm = new GameManager();
const room = gm.createRoom('socket_host_123', 'Commander', '🦊');
console.log('✓ Room created code:', room.code);
if (room.code.length !== 4) {
  throw new Error('Room code length invalid');
}
if (room.players.size !== 1) {
  throw new Error('Host player not added to room');
}
if (!room.isPublic) throw new Error('Default room should be public');
const privRoom = gm.createRoom('socket_host_999', 'Ghost', '👤', false);
if (privRoom.isPublic) throw new Error('Private room should not be public');
const foundPub = gm.findAvailablePublicRoom();
if (!foundPub || foundPub.code !== room.code) throw new Error('Public matchmaking room not found');
const pubList = gm.getPublicRooms();
if (pubList.length !== 1 || pubList[0].code !== room.code) throw new Error('Public rooms list mismatch');

console.log('🎉 ALL INTEGRITY TESTS PASSED SUCCESSFULLY!');
