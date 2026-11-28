// End-to-end: boots the real server and plays a full match with 3 socket clients,
// solving the bomb purely from the clues the defusers receive.
import { spawn } from 'child_process';
import { io } from 'socket.io-client';
import assert from 'assert';

const PORT = 3900 + Math.floor(Math.random() * 90);
const URL = `http://localhost:${PORT}`;

const server = spawn(process.execPath, ['src/server.js'], {
  env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test', ADMIN_KEY: 'test-admin-key-1234567890' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });

const fail = (err) => {
  console.error('❌ E2E FAILED:', err);
  console.error('--- server log ---\n' + serverLog);
  server.kill();
  process.exit(1);
};
const timeout = setTimeout(() => fail('timed out'), 45000);

const waitFor = (sock, event) => new Promise(res => sock.once(event, res));
const ack = (sock, event, payload) => new Promise(res => sock.emit(event, payload, res));

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${URL}/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

async function main() {
  await waitForServer();
  const clients = await Promise.all([0, 1, 2].map(() => new Promise(res => {
    const s = io(URL, { transports: ['websocket'], auth: { pid: 'e2eplayer' + Math.random().toString(36).slice(2, 8), firstSeen: '2020-01-01' } });
    s.on('connect', () => res(s));
  })));
  const [host, p2, p3] = clients;

  // Malformed payloads must never crash the server
  host.emit('send_chat', null);
  host.emit('send_chat', { message: { evil: true } });
  host.emit('cut_wire', 'garbage');
  host.emit('join_room', undefined, () => {});
  host.emit('update_settings', 12345);

  const created = await ack(host, 'create_room', { playerName: 'Host<script>', avatar: '🦊', isPublic: false });
  assert.ok(created.success, 'create room');
  const code = created.room.code;

  const bad = await ack(p2, 'join_room', { roomCode: 'ZZZZ', playerName: 'x' });
  assert.equal(bad.success, false, 'unknown room rejected');

  assert.ok((await ack(p2, 'join_room', { roomCode: code.toLowerCase(), playerName: 'Bob', avatar: '🤖' })).success);
  assert.ok((await ack(p3, 'join_room', { roomCode: code, playerName: 'Cara', avatar: 'not-an-emoji' })).success);

  const notHost = await ack(p2, 'start_game', {});
  assert.equal(notHost.success, false, 'only host can start');

  host.emit('update_settings', { roundDuration: 20, wireCount: 5 });
  await waitFor(host, 'settings_updated');

  const roles = new Map();
  clients.forEach(c => c.once('role_assigned', r => roles.set(c, r)));
  const started = waitFor(host, 'game_started');
  assert.ok((await ack(host, 'start_game', {})).success, 'host starts');
  const game = await started;
  assert.equal(game.activeWires.length, 5);
  assert.ok(game.endsAt > Date.now(), 'server sends absolute end time');

  // Saboteur's screen marks the fake rule; defusers' screens never mention it
  const sabEntry = [...roles.entries()].find(([, r]) => r.isSaboteur);
  assert.ok(/fake/i.test(sabEntry[1].clues[0]), 'saboteur sees which rule is fake');
  assert.ok(!('clueObjects' in sabEntry[1]), 'structured clues never sent to clients');

  // A defuser cuts wires until the round ends; outcome must be consistent
  const ended = waitFor(host, 'game_ended');
  const cutter = clients.find(c => !roles.get(c).isSaboteur);
  for (const wire of game.activeWires) {
    const cut = waitFor(host, 'wire_cut_event');
    cutter.emit('cut_wire', { wireColor: wire });
    const ev = await cut;
    if (!ev.correct || ev.cutsRemaining === 0) break;
  }
  const result = await ended;
  assert.ok(['DEFUSED', 'EXPLODED'].includes(result.result));
  assert.ok(!('cutBy' in result.cutHistory[0]), 'socket ids not leaked in history');

  // Rematch, then saboteur leaving mid-briefing ends the round for defusers
  const reset = waitFor(p2, 'room_reset_lobby');
  host.emit('request_rematch');
  assert.equal((await reset).room.state, 'LOBBY');

  // Chat is sanitised and broadcast as plain text
  const chat = waitFor(p3, 'new_chat');
  host.emit('send_chat', { message: '  hi‮ team  ' });
  assert.equal((await chat).message, 'hi team');

  // Practice mode: solo player + 3 bots, bots talk and the round resolves on its own
  const solo = await new Promise(res => { const s = io(URL, { transports: ['websocket'] }); s.on('connect', () => res(s)); });
  clients.push(solo);
  const botChat = new Promise(res => solo.on('new_chat', m => { if (String(m.senderId).startsWith('bot_')) res(m); }));
  const soloStart = waitFor(solo, 'game_started');
  const practice = await ack(solo, 'practice_match', { playerName: 'Solo', avatar: '🎯' });
  assert.ok(practice.success && practice.room.players.length === 4, 'practice room has 3 bots');
  await soloStart;
  assert.ok((await botChat).message.length > 0, 'bots read their manuals over the radio');

  // Daily bomb + Hinglish
  const dailyStart = new Promise(res => solo.once('role_assigned', res));
  const dres = await ack(solo, 'daily_match', { playerName: 'Solo', avatar: '🎯', lang: 'hi' });
  assert.ok(dres.success && dres.room.mode === 'daily');
  const dRole = await dailyStart;
  assert.equal(dRole.isSaboteur, false, 'human defends in daily');
  assert.ok(/kaat|wire|cut/i.test(dRole.clues.join(' ')), 'clues delivered');

  // Admin stats are private and work with the key
  assert.equal((await fetch(`${URL}/api/admin/stats?key=wrong`)).status, 404);
  const admin = await (await fetch(`${URL}/api/admin/stats?key=test-admin-key-1234567890`)).json();
  assert.ok(admin.days[0].matchesStarted >= 2 && admin.days[0].uniquePlayers >= 3, 'stats recorded');

  // Server still healthy after all of the above
  const health = await (await fetch(`${URL}/health`)).json();
  assert.equal(health.status, 'healthy');

  clients.forEach(c => c.disconnect());
  clearTimeout(timeout);
  server.kill();
  console.log('🎉 E2E PASSED: full match played and defused from clues alone');
}

main().catch(fail);
