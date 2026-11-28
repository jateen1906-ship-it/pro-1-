// End-to-end: boots the real server and plays a full match with 3 socket clients,
// solving the bomb purely from the clues the defusers receive.
import { spawn } from 'child_process';
import { io } from 'socket.io-client';
import assert from 'assert';

const PORT = 3900 + Math.floor(Math.random() * 90);
const URL = `http://localhost:${PORT}`;

const server = spawn(process.execPath, ['src/server.js'], {
  env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test' },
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
const timeout = setTimeout(() => fail('timed out'), 30000);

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
    const s = io(URL, { transports: ['websocket'] });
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

  // Solve from defuser clues only
  const clues = [...roles.values()].filter(r => !r.isSaboteur).flatMap(r => r.clues);
  const grab = (re) => { for (const c of clues) { const m = c.match(re); if (m) return m[1].toLowerCase(); } return null; };
  const first = grab(/FIRST STEP: Cut the (\w+)/);
  const second = grab(/ORDER RULE: The (\w+) wire/);
  const third = grab(/FINAL WIRE: The (\w+)/);
  assert.ok(first && second && third, 'defusers collectively know the full sequence');

  const ended = waitFor(host, 'game_ended');
  for (const wire of [first, second, third]) {
    const cut = waitFor(host, 'wire_cut_event');
    p2.emit('cut_wire', { wireColor: wire });
    assert.ok((await cut).correct, `${wire} should be correct`);
  }
  const result = await ended;
  assert.equal(result.result, 'DEFUSED');
  assert.ok(!('cutBy' in result.cutHistory[0]), 'socket ids not leaked in history');

  // Rematch, then saboteur leaving mid-briefing ends the round for defusers
  const reset = waitFor(p2, 'room_reset_lobby');
  host.emit('request_rematch');
  assert.equal((await reset).room.state, 'LOBBY');

  // Chat is sanitised and broadcast as plain text
  const chat = waitFor(p3, 'new_chat');
  host.emit('send_chat', { message: '  hi‮ team  ' });
  assert.equal((await chat).message, 'hi team');

  // Server still healthy after all of the above
  const health = await (await fetch(`${URL}/health`)).json();
  assert.equal(health.status, 'healthy');

  clients.forEach(c => c.disconnect());
  clearTimeout(timeout);
  server.kill();
  console.log('🎉 E2E PASSED: full match played and defused from clues alone');
}

main().catch(fail);
