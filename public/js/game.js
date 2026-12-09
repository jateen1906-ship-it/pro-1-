import { sound } from './audio.js';
import { particles } from './particles.js';
import { progress } from './progress.js';
import { platform } from './platform.js';

/* =========================================================
   Utilities
   ========================================================= */

// localStorage can throw inside sandboxed iframes (itch.io, portals) — never let it crash the game.
const storage = {
  get(key, fallback = '') {
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* ignore */ }
  }
};

const $ = (id) => document.getElementById(id);

/** Create an element safely (text is never parsed as HTML). */
function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

const SERVER_URL = (window.SERVER_URL || '').replace(/\/+$/, '');
const CDN_SOCKET_IO = 'https://cdnjs.cloudflare.com/ajax/libs/socket.io/4.8.1/socket.io.min.js';
const AVATARS = ['🦊', '🤖', '🕵️', '💣', '⚡', '🦹', '🎯', '👾', '🧨', '👽', '🐉', '👑', '💀'];
const WIRE_HEX = { red: '#ff3344', blue: '#3b9bff', green: '#22e08a', yellow: '#ffcc00', purple: '#b86bff' };

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

async function loadSocketIo() {
  if (window.io) return;
  try {
    await loadScript(`${SERVER_URL}/socket.io/socket.io.js`);
  } catch {
    await loadScript(CDN_SOCKET_IO);
  }
}

function randomAgentName() {
  return `Agent_${Math.floor(Math.random() * 9000 + 1000)}`;
}

/* =========================================================
   State
   ========================================================= */
const state = {
  socket: null,
  playerName: storage.get('ds_name'),
  playerAvatar: AVATARS.includes(storage.get('ds_avatar')) && progress.isAvatarUnlocked(storage.get('ds_avatar')) ? storage.get('ds_avatar') : '🦊',
  lang: storage.get('ds_lang') === 'hi' ? 'hi' : 'en',
  isEngineer: false,
  lastResult: null,
  autostartAt: 0,
  autostartOffset: 0,
  autostartTimer: null,
  createPrivacy: 'public',
  currentRoom: null,
  isSaboteur: false,
  myClues: [],
  truthIntel: null,
  isHost: false,
  endsAt: 0,
  clockOffset: 0,
  roundDuration: 45,
  clockRaf: null,
  lastWholeSecond: null,
  everConnected: false
};

const views = {
  home: $('viewHome'),
  lobby: $('viewLobby'),
  briefing: $('viewBriefing'),
  playing: $('viewPlaying'),
  ended: $('viewEnded')
};
let currentView = 'home';

function showView(key) {
  platform.syncRoom(state.currentRoom);
  if (key === 'briefing' || key === 'playing') platform.gameplayStart();
  else platform.gameplayStop();
  if (currentView === key) return;
  currentView = key;
  Object.entries(views).forEach(([k, v]) => v.classList.toggle('active', k === key));
  document.body.dataset.view = key;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (key !== 'playing') stopClock();
  if (key === 'home') refreshOnlineCount();
}

/* =========================================================
   Toasts & busy states
   ========================================================= */
function toast(message, type = 'info', ms = 3200) {
  const stack = $('toastStack');
  if (!stack) return;
  const t = el('div', `toast toast-${type}`, message);
  t.setAttribute('role', type === 'error' ? 'alert' : 'status');
  stack.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    t.addEventListener('transitionend', () => t.remove(), { once: true });
    setTimeout(() => t.remove(), 600);
  }, ms);
  while (stack.children.length > 4) stack.firstChild.remove();
}

function setBusy(btn, busy) {
  if (!btn) return;
  btn.disabled = busy;
  btn.classList.toggle('is-busy', busy);
  btn.setAttribute('aria-busy', String(busy));
}

/** Emit with acknowledgement + timeout so buttons never hang forever. */
function emitAck(event, payload, timeoutMs = 6000) {
  return new Promise((resolve) => {
    if (!state.socket || !state.socket.connected) {
      resolve({ success: false, error: 'Not connected to the server. Retrying...' });
      return;
    }
    state.socket.timeout(timeoutMs).emit(event, payload, (err, res) => {
      if (err) resolve({ success: false, error: 'Server did not respond. Please try again.' });
      else resolve(res || { success: false, error: 'Unexpected server response.' });
    });
  });
}

/* =========================================================
   Socket
   ========================================================= */
function setConnectionStatus(status) {
  const pill = $('connectionPill');
  const badge = $('connectionBadge');
  const labels = { online: 'ONLINE', offline: 'OFFLINE', connecting: 'CONNECTING' };
  if (pill) pill.dataset.status = status;
  if (badge) badge.textContent = labels[status] || status;
  document.querySelectorAll('[data-requires-connection]').forEach(b => {
    b.classList.toggle('is-disabled', status !== 'online');
  });
}

function showOverlay(show, title, text, retry = false) {
  const overlay = $('connectionOverlay');
  if (!overlay) return;
  overlay.classList.toggle('hidden', !show);
  if (title) $('connectionOverlayTitle').textContent = title;
  if (text) $('connectionOverlayText').textContent = text;
  $('connectionRetryBtn').classList.toggle('hidden', !retry);
}

function initSocket() {
  state.socket = window.io(SERVER_URL || undefined, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 800,
    reconnectionDelayMax: 5000,
    timeout: 10000,
    auth: { pid: progress.playerId(), firstSeen: progress.data.firstSeen }
  });
  const s = state.socket;

  s.on('connect', () => {
    setConnectionStatus('online');
    showOverlay(false);

    if (state.currentRoom && !s.recovered) {
      // Server no longer has our seat — reset cleanly instead of leaving a ghost lobby.
      resetToHome();
      toast('Connection lost — you were removed from the squad.', 'error', 4500);
    } else if (state.everConnected && state.currentRoom) {
      toast('Reconnected!', 'success');
    }
    state.everConnected = true;
    refreshOnlineCount();
  });

  s.on('disconnect', (reason) => {
    setConnectionStatus('offline');
    if (reason === 'io client disconnect') return;
    if (state.currentRoom) showOverlay(true, 'RECONNECTING...', 'Hold tight — your seat is saved for a few seconds.');
  });

  s.on('connect_error', (err) => {
    setConnectionStatus('connecting');
    if (err && err.message === 'server_busy') {
      showOverlay(true, 'SERVERS ARE PACKED 🔥', 'So many agents online! Retrying automatically in a few seconds...', false);
      // Middleware rejections are not retried by socket.io automatically
      setTimeout(() => { if (!s.connected) s.connect(); }, 6000 + Math.random() * 6000);
      return;
    }
    if (!state.everConnected) {
      showOverlay(true, 'CONNECTING TO SERVER', 'Waking up the server — this can take up to 30 seconds on first load.', true);
    }
  });

  s.on('server_restarting', () => toast('Server is restarting for an update. Hang tight!', 'warn', 5000));

  s.on('player_joined', ({ player, room }) => {
    state.currentRoom = room;
    updateLobbyUI();
    sound.join();
    toast(`${player.avatar} ${player.name} joined the squad`, 'info', 2200);
    addSystemMessage(`${player.name} joined the squad.`);
  });

  s.on('player_left', ({ playerName, room }) => {
    const wasHost = state.isHost;
    state.currentRoom = room;
    updateLobbyUI();
    if (currentView === 'ended') updateRematchControls();
    addSystemMessage(`${playerName} left the squad.`);
    if (currentView === 'lobby') toast(`${playerName} left`, 'info', 2000);
    if (!wasHost && state.isHost) toast('You are now the host 👑', 'success');
  });

  s.on('autostart_scheduled', ({ at, serverNow }) => {
    if (!state.currentRoom) return;
    state.currentRoom.autoStartAt = at;
    state.currentRoom.serverNow = serverNow;
    updateAutostartBanner();
  });

  s.on('scan_result', ({ targetName, tampered }) => {
    const box = $('scanResult');
    box.textContent = `${targetName}: ${tampered ? 'TAMPERED ⚠️ — their manual is fake!' : 'CLEAN ✅ — their manual is real.'}`;
    box.className = `scan-result ${tampered ? 'bad' : 'ok'}`;
    $('scanTargets').replaceChildren();
    sound.join();
  });

  s.on('room_updated', ({ room }) => {
    state.currentRoom = room;
    updateLobbyUI();
  });

  s.on('settings_updated', ({ settings, isPublic }) => {
    if (!state.currentRoom) return;
    state.currentRoom.settings = settings;
    if (typeof isPublic === 'boolean') state.currentRoom.isPublic = isPublic;
    updateLobbyUI();
  });

  s.on('role_assigned', (data) => {
    state.isSaboteur = Boolean(data.isSaboteur);
    state.isEngineer = Boolean(data.isEngineer);
    state.myClues = Array.isArray(data.clues) ? data.clues : [];
    state.truthIntel = data.truthIntel;
    renderRoleBriefing(data);
  });

  s.on('briefing_started', ({ countdown, activeWires }) => {
    if (state.currentRoom) state.currentRoom.state = 'BRIEFING';
    $('chatMessages').replaceChildren();
    setBriefingCount(countdown);
    showView('briefing');
    sound.urgentBeep();
    renderWires(activeWires);
    coach.show('briefing');
  });

  s.on('briefing_tick', ({ countdown }) => {
    setBriefingCount(countdown);
    if (countdown > 0) sound.urgentBeep();
  });

  s.on('game_started', ({ duration, endsAt, serverNow, activeWires, wireStatus, cutsNeeded, players = [] }) => {
    renderScanner(players);
    if (state.currentRoom) state.currentRoom.state = 'PLAYING';
    state.roundDuration = duration;
    syncClock(endsAt, serverNow);
    renderWires(activeWires, wireStatus);
    renderSidebarIntel();
    setCutsLeft(cutsNeeded);
    showView('playing');
    sound.armed();

    $('lastActionNotice').textContent = 'Clock is running. Compare manuals before you cut.';
    $('ledArmed').classList.add('active');
    $('ledSafe').classList.remove('active');
    startClock();
    coach.show('playing');
  });

  s.on('clock_tick', ({ timer, endsAt, serverNow }) => {
    if (endsAt) syncClock(endsAt, serverNow);
    if (timer <= 10) sound.urgentBeep();
    else sound.tick();
  });

  s.on('wire_cut_event', ({ wire, cutByName, correct, cutsRemaining }) => {
    sound.wireCut();
    const row = document.querySelector(`.wire-row[data-wire="${CSS.escape(wire)}"]`);
    if (row) {
      row.classList.add('cut', correct ? 'cut-safe' : 'cut-fatal');
      row.disabled = true;
      row.setAttribute('aria-label', `${wire} wire, cut`);
      const r = row.getBoundingClientRect();
      particles.createSparks(r.left + r.width / 2, r.top + r.height / 2, 45, WIRE_HEX[wire] || '#fff');
    }
    const ticker = $('lastActionNotice');
    ticker.replaceChildren(el('span', correct ? 'text-green' : 'text-red',
      correct
        ? `${cutByName} cut ${wire.toUpperCase()} — safe. ${cutsRemaining} to go.`
        : `${cutByName} cut ${wire.toUpperCase()} — wrong wire.`));
    ticker.classList.remove('flash');
    void ticker.offsetWidth;
    ticker.classList.add('flash');
    if (correct) setCutsLeft(cutsRemaining);
  });

  s.on('game_ended', (data) => {
    stopClock();
    if (state.currentRoom) {
      state.currentRoom.state = 'ENDED';
      state.currentRoom.hostId = data.hostId;
      state.currentRoom.players = data.players;
    }
    if (data.result === 'DEFUSED') $('ledSafe').classList.add('active');
    coach.hide();
    const wasSaboteur = (data.saboteurIds || [data.saboteurId]).includes(state.socket.id);
    const won = data.result === 'DEFUSED' ? !wasSaboteur : data.result === 'EXPLODED' ? wasSaboteur : false;
    const prog = progress.recordMatch({ won, wasSaboteur, mode: data.mode, elapsed: data.elapsed, aborted: data.result === 'ABORTED' });
    state.lastResult = { ...data, won, wasSaboteur, prog };
    coach.finishIfActive();
    // Let the final wire-cut animation land before switching screens
    setTimeout(() => {
      showView('ended');
      renderDebrief(data);
    }, data.result === 'ABORTED' ? 0 : 650);
  });

  s.on('room_reset_lobby', ({ room }) => {
    state.currentRoom = room;
    renderProfile();
    updateLobbyUI();
    showView('lobby');
  });

  s.on('new_chat', (msg) => addChatMessage(msg));
}

/* =========================================================
   Clock (smooth, server-authoritative)
   ========================================================= */
function syncClock(endsAt, serverNow) {
  state.endsAt = endsAt;
  if (serverNow) state.clockOffset = serverNow - Date.now();
}

function remainingMs() {
  return Math.max(0, state.endsAt - (Date.now() + state.clockOffset));
}

function renderClock() {
  const ms = remainingMs();
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const cs = Math.floor((ms % 1000) / 10);
  $('bombClockDisplay').textContent =
    `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;

  const pct = Math.max(0, Math.min(100, (ms / (state.roundDuration * 1000)) * 100));
  $('timerProgressFill').style.transform = `scaleX(${pct / 100})`;

  const urgent = ms <= 10000;
  $('hudTimerCard').classList.toggle('urgent', urgent);
  document.body.classList.toggle('danger-pulse', urgent && ms > 0);

  state.clockRaf = requestAnimationFrame(renderClock);
}

function startClock() {
  stopClock();
  state.clockRaf = requestAnimationFrame(renderClock);
}

function stopClock() {
  if (state.clockRaf) cancelAnimationFrame(state.clockRaf);
  state.clockRaf = null;
  document.body.classList.remove('danger-pulse');
}

function setCutsLeft(n) {
  const label = $('cutsLeftLabel');
  if (label) label.textContent = n > 0 ? `${n} TO GO` : 'DEFUSED';
}

function setBriefingCount(n) {
  const d = $('briefingTimerDisplay');
  d.textContent = Math.max(0, n);
  d.classList.remove('pop');
  void d.offsetWidth;
  d.classList.add('pop');
}

/* =========================================================
   Lobby
   ========================================================= */
function checkHostStatus() {
  if (!state.currentRoom || !state.socket) return;
  state.isHost = state.currentRoom.hostId === state.socket.id;
  const count = state.currentRoom.players.length;
  const minPlayers = 2;

  $('hostControlsPanel').classList.toggle('hidden', !state.isHost);
  $('guestSettingsSummary').classList.toggle('hidden', state.isHost);
  $('startMissionBtn').classList.toggle('hidden', !state.isHost);
  $('botControls').classList.toggle('hidden', !state.isHost);
  const bots = state.currentRoom.players.filter(p => p.isBot).length;
  $('removeBotsBtn').classList.toggle('hidden', bots === 0);
  $('addBotBtn').disabled = count >= (state.currentRoom.maxPlayers || 10);

  const addBotBtn = $('addBotBtn');
  addBotBtn.addEventListener('click', () => runAction(addBotBtn, 'add_bot', {}, () => {}));
  $('removeBotsBtn').addEventListener('click', () => { sound.click(); state.socket.emit('remove_bots', {}, () => {}); });

  const startBtn = $('startMissionBtn');
  startBtn.disabled = count < minPlayers;

  const note = $('lobbyWaitingNote');
  if (state.isHost) {
    note.textContent = count < minPlayers
      ? 'Nobody here yet. Add a bot to start now, or send the code to a friend.'
      : `${count} agents ready${bots ? ` (${bots} bot${bots === 1 ? '' : 's'})` : ''}. Real players who join replace bots.`;
  } else {
    note.textContent = 'Waiting for the host to start…';
  }
}

function updateLobbyUI() {
  const room = state.currentRoom;
  platform.syncRoom(room);
  if (!room) return;
  checkHostStatus();
  const max = room.maxPlayers || 10;

  $('displayRoomCode').textContent = room.code;
  $('lobbyPlayerCount').textContent = `${room.players.length} / ${max} players`;

  const list = $('lobbyPlayerList');
  const frag = document.createDocumentFragment();
  room.players.forEach(p => {
    const card = el('div', 'player-pod-active');
    if (p.id === state.socket.id) card.classList.add('is-me');
    card.append(
      el('span', 'pod-avatar', p.avatar || '👤'),
      el('span', 'pod-name', p.name + (p.id === state.socket.id ? ' (you)' : '')),
      p.id === room.hostId ? el('span', 'pod-host-pill', 'HOST')
        : p.isBot ? el('span', 'pod-ready-pill pod-bot-pill', 'BOT') : el('span', 'pod-ready-pill', 'READY')
    );
    frag.appendChild(card);
  });

  for (let i = room.players.length; i < max; i++) {
    const empty = el('button', 'player-pod-empty');
    empty.type = 'button';
    empty.title = 'Copy invite link';
    empty.append(el('span', 'empty-plus', '+'), el('span', 'empty-label', 'INVITE'));
    empty.addEventListener('click', () => { sound.click(); copyInviteLink(); });
    frag.appendChild(empty);
  }
  list.replaceChildren(frag);

  const settings = room.settings || {};
  const setActive = (selector, val) => {
    document.querySelectorAll(selector).forEach(p => {
      const on = String(p.dataset.val) === String(val);
      p.classList.toggle('active', on);
      p.setAttribute('aria-pressed', String(on));
    });
  };
  setActive('#durationSwitchGroup .switch-pill', settings.roundDuration);
  setActive('#wiresSwitchGroup .switch-pill', settings.wireCount);
  setActive('#saboteurSwitchGroup .switch-pill', settings.saboteurCount || 1);
  setActive('#engineerSwitchGroup .switch-pill', settings.engineer === false ? 'off' : 'on');

  const isPub = room.isPublic !== false;
  setActive('#lobbyPrivacySwitchGroup .switch-pill', isPub ? 'public' : 'private');
  $('lobbyPrivacyBadge').classList.toggle('private', !isPub);
  $('lobbyPrivacyIcon').textContent = isPub ? '🌐' : '🔒';
  $('lobbyPrivacyText').textContent = isPub ? 'PUBLIC ROOM' : 'PRIVATE ROOM';

  $('guestSettingsSummary').textContent =
    `⏱ ${settings.roundDuration || 45}s · 🧨 ${settings.wireCount || 4} wires · 😈 ${settings.saboteurCount || 1} saboteur${(settings.saboteurCount || 1) > 1 ? 's' : ''} · ${isPub ? '🌐 Public' : '🔒 Private'}`;

  // WhatsApp invite link
  const waText = `Join my DEFUSE: SABOTEUR squad 💣 Room code: ${room.code}\n${inviteUrl()}`;
  $('whatsappInviteBtn').href = `https://wa.me/?text=${encodeURIComponent(waText)}`;

  updateAutostartBanner();
  updateUrlRoom(room.code);
}

function updateAutostartBanner() {
  const room = state.currentRoom;
  const banner = $('autostartBanner');
  clearInterval(state.autostartTimer);
  if (!room || !room.autoStartAt || room.state !== 'LOBBY') {
    banner.classList.add('hidden');
    return;
  }
  const offset = (room.serverNow || Date.now()) - Date.now();
  const tick = () => {
    const left = Math.max(0, Math.ceil((room.autoStartAt - (Date.now() + offset)) / 1000));
    $('autostartCount').textContent = left;
    if (left <= 0 || currentView !== 'lobby') {
      clearInterval(state.autostartTimer);
      banner.classList.add('hidden');
    }
  };
  banner.classList.remove('hidden');
  tick();
  state.autostartTimer = setInterval(tick, 250);
}

/* =========================================================
   Profile & progression
   ========================================================= */
function renderProfile() {
  const d = progress.data;
  $('profileLevel').textContent = progress.level;
  $('profileTitle').textContent = progress.title;
  $('profileXpFill').style.transform = `scaleX(${Math.max(0.02, progress.levelProgress)})`;
  const winPct = d.games ? Math.round((d.wins / d.games) * 100) : 0;
  $('profileStats').textContent = d.games
    ? `${d.games} games · ${winPct}% wins · 🛡️ ${d.defWins}/${d.defGames} · 😈 ${d.sabWins}/${d.sabGames}`
    : 'Play your first round';
  const streak = progress.dailyStreak;
  $('profileStreak').textContent = streak ? `🔥 ${streak}` : '';
  $('dailySub').textContent = progress.data.daily.last === new Date().toISOString().slice(0, 10)
    ? `✅ Defused today · streak ${streak}`
    : streak ? `Keep your 🔥 ${streak}-day streak alive!` : 'Same bomb for everyone today';

  document.querySelectorAll('#avatarPicker .avatar-pod').forEach(b => {
    const locked = !progress.isAvatarUnlocked(b.dataset.avatar);
    b.classList.toggle('locked', locked);
    b.title = locked ? `Unlocks at level ${progress.unlockLevel(b.dataset.avatar)}` : '';
    b.dataset.lock = locked ? `Lv${progress.unlockLevel(b.dataset.avatar)}` : '';
  });
}

function shareText() {
  const r = state.lastResult;
  if (!r) return '';
  const base = window.PROMO_URL || window.SHARE_URL || `${window.location.origin}${window.location.pathname}`;
  const outcome = r.result === 'DEFUSED'
    ? `✅ We DEFUSED the bomb in ${r.elapsed}s`
    : r.result === 'EXPLODED' ? `💥 We EXPLODED after ${r.elapsed}s` : '⚠️ Mission aborted';
  const sab = r.wasSaboteur ? 'I was the saboteur 😈' : `${r.saboteurName} was the saboteur 🕵️`;
  const daily = r.mode === 'daily' ? `📅 Daily Bomb ${r.dailyKey}${progress.dailyStreak ? ` · 🔥${progress.dailyStreak}` : ''}\n` : '';
  return `💣 DEFUSE: SABOTEUR\n${daily}${outcome} — ${sab}\nCan your squad do better? ${base}`;
}

async function shareResult() {
  const text = shareText();
  state.socket.emit('track', { event: 'share_result' });
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ text }); return; } catch { /* cancelled */ }
  }
  toast((await copyText(text)) ? 'Result copied — paste it anywhere! 📋' : text, 'success', 3000);
}

/* =========================================================
   Engineer scanner
   ========================================================= */
function renderScanner(players) {
  const panel = $('scannerPanel');
  panel.classList.toggle('hidden', !state.isEngineer);
  $('scanResult').textContent = '';
  $('scanResult').className = 'scan-result';
  if (!state.isEngineer) return;
  $('scanTargets').replaceChildren(...players.filter(p => p.id !== state.socket.id).map(p => {
    const b = el('button', 'scan-target', `${p.avatar} ${p.name}`);
    b.type = 'button';
    b.addEventListener('click', async () => {
      sound.click();
      document.querySelectorAll('.scan-target').forEach(x => { x.disabled = true; });
      const res = await emitAck('scan_player', { targetId: p.id });
      if (!res.success) toast('Scanner unavailable right now.', 'error');
    });
    return b;
  }));
}

/* =========================================================
   Tutorial (coach marks) — shown once, during your first practice round
   ========================================================= */
const COACH_STEPS = {
  briefing: [
    'This is your SECRET MANUAL. Only you can see it. Each player gets different rules.',
    'Someone has a FAKE rule (the saboteur). Your job: share your rules and compare with the others.'
  ],
  playing: [
    'Read your rules out loud (or type them in the radio). Bots post theirs in the chat ↘',
    'Tap a wire to cut it — in the right order! A wrong cut = BOOM. Watch the clock!'
  ]
};

const coach = {
  active: false,
  step: 0,
  queue: [],
  total: 4,
  done: storage.get('ds_tutorial') === 'done',

  shouldRun() {
    return !this.done && state.currentRoom && (state.currentRoom.mode === 'practice' || progress.data.games === 0);
  },
  show(phase) {
    if (!this.shouldRun()) return;
    this.active = true;
    this.queue = [...COACH_STEPS[phase]];
    this.next();
  },
  next() {
    const text = this.queue.shift();
    if (!text) { $('coachMark').classList.add('hidden'); return; }
    this.step++;
    $('coachStep').textContent = `TUTORIAL ${Math.min(this.step, this.total)}/${this.total}`;
    $('coachText').textContent = text;
    const box = $('coachMark');
    box.classList.remove('hidden', 'pop');
    void box.offsetWidth;
    box.classList.add('pop');
  },
  hide() { $('coachMark').classList.add('hidden'); },
  finishIfActive() {
    if (!this.active) return;
    this.active = false;
    this.done = true;
    storage.set('ds_tutorial', 'done');
    state.socket.emit('track', { event: 'tutorial_done' });
  },
  skip() {
    this.queue = [];
    this.hide();
    this.active = false;
    this.done = true;
    storage.set('ds_tutorial', 'done');
    state.socket.emit('track', { event: 'tutorial_skip' });
  }
};

function updateUrlRoom(code) {
  try {
    const url = new URL(window.location.href);
    if (code) url.searchParams.set('room', code);
    else url.searchParams.delete('room');
    window.history.replaceState({}, '', url);
  } catch { /* sandboxed iframes may block history */ }
}

function inviteUrl() {
  const cgLink = platform.active && state.currentRoom ? platform.inviteLink(state.currentRoom.code) : null;
  if (cgLink) return cgLink;
  const base = window.SHARE_URL || `${window.location.origin}${window.location.pathname}`;
  try {
    const url = new URL(base);
    url.searchParams.set('room', state.currentRoom.code);
    return url.toString();
  } catch {
    return base;
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for iframes without clipboard permission
    const ta = el('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

async function copyInviteLink() {
  if (!state.currentRoom) return;
  const code = state.currentRoom.code;
  const text = `Join my DEFUSE: SABOTEUR squad! Room code: ${code}\n${inviteUrl()}`;
  const ok = await copyText(text);
  const btn = $('copyInviteLinkBtn');
  if (ok) {
    const lbl = btn.querySelector('.lbl');
    if (lbl) lbl.textContent = 'Copied';
    btn.classList.add('copied');
    setTimeout(() => { if (lbl) lbl.textContent = 'Copy invite'; btn.classList.remove('copied'); }, 2000);
    toast('Invite copied — paste it to your friends!', 'success', 2200);
  } else {
    toast(`Share this room code: ${code}`, 'info', 5000);
  }
}

function enterRoom(room) {
  state.currentRoom = room;
  $('chatMessages').replaceChildren();
  updateLobbyUI();
  showView('lobby');
}

function resetToHome() {
  coach.hide();
  clearInterval(state.autostartTimer);
  renderProfile();
  state.currentRoom = null;
  state.isHost = false;
  stopClock();
  showOverlay(false);
  updateUrlRoom(null);
  showView('home');
}

/* =========================================================
   Briefing / Playing / Debrief rendering
   ========================================================= */
function clueParagraph(text) {
  const p = el('p', 'clue-line');
  p.append(el('strong', '', '• '), document.createTextNode(text));
  return p;
}

function renderRoleBriefing(data) {
  const card = $('roleCard');
  const title = $('roleTitle');
  const truth = $('roleTruthIntel');

  card.className = `role-reveal-box ${data.isSaboteur ? 'role-saboteur' : 'role-defuser'} reveal-in`;
  if (data.isEngineer) card.classList.add('role-engineer');
  $('roleBadge').textContent = data.isSaboteur ? 'Your role · secret'
    : data.isEngineer ? 'Your role · engineer' : 'Your role · defuser';
  title.textContent = data.isSaboteur
    ? (data.saboteurCount > 1 ? "You're a saboteur" : "You're the saboteur")
    : data.isEngineer ? "You're the engineer" : "You're a defuser";
  title.style.color = data.isSaboteur ? 'var(--destructive)' : 'var(--success)';
  $('roleObjective').textContent = data.objective || '';

  if (data.isSaboteur && data.truthIntel) {
    truth.textContent = data.truthIntel;
    truth.classList.remove('hidden');
  } else {
    truth.classList.add('hidden');
  }

  $('roleClueList').replaceChildren(...state.myClues.map(clueParagraph));
}

function renderWires(activeWires = [], wireStatus = {}) {
  const container = $('wiresContainer');
  const frag = document.createDocumentFragment();

  activeWires.forEach((color, idx) => {
    const isCut = wireStatus[color] === 'cut';
    const row = el('button', `wire-row${isCut ? ' cut' : ''}`);
    row.type = 'button';
    row.dataset.wire = color;
    row.disabled = isCut;
    row.style.setProperty('--i', idx);
    row.setAttribute('aria-label', `Cut the ${color} wire`);

    const label = el('span', 'wire-label', `${color.toUpperCase()}`);
    label.style.color = WIRE_HEX[color];
    row.append(
      el('span', 'wire-terminal'),
      el('span', `wire-strand ${color}`),
      label,
      el('span', 'wire-action-hint', '✂️ CUT'),
      el('span', 'wire-terminal')
    );

    row.addEventListener('click', () => {
      if (row.disabled || row.classList.contains('cut') || currentView !== 'playing') return;
      sound.click();
      row.classList.add('pending');
      state.socket.emit('cut_wire', { wireColor: color });
      if (navigator.vibrate) navigator.vibrate(30);
    });

    frag.appendChild(row);
  });

  container.replaceChildren(frag);
}

function renderSidebarIntel() {
  const pill = $('sidebarRolePill');
  pill.textContent = state.isSaboteur ? 'SABOTEUR' : state.isEngineer ? 'ENGINEER' : 'DEFUSER';
  pill.className = `role-pill-indicator${state.isSaboteur ? ' saboteur' : ''}`;

  const nodes = state.myClues.map(clueParagraph);
  if (state.isSaboteur && state.truthIntel) {
    nodes.push(el('p', 'truth-intel-line', state.truthIntel));
  }
  $('sidebarCluesContent').replaceChildren(...nodes);
}

function renderDebrief(data) {
  const banner = $('debriefBanner');
  const title = $('debriefTitle');

  if (data.result === 'DEFUSED') {
    sound.defuseVictory();
    banner.className = 'debrief-hero-banner victory';
    title.textContent = 'Bomb defused';
    particles.confetti();
  } else if (data.result === 'ABORTED') {
    banner.className = 'debrief-hero-banner aborted';
    title.textContent = 'Round cancelled';
  } else {
    sound.explosion();
    particles.shakeScreen(20, 800);
    particles.explode();
    banner.className = 'debrief-hero-banner defeat';
    title.textContent = 'Boom.';
  }
  $('debriefReason').textContent = data.reason || '';

  const iWasSaboteur = (data.saboteurIds || [data.saboteurId]).includes(state.socket.id);
  $('xpGainPanel').replaceChildren();
  const prog = state.lastResult && state.lastResult.prog;
  if (prog && prog.xpGained) {
    $('xpGainPanel').append(el('div', 'xp-line', `+${prog.xpGained} XP · Level ${prog.level} ${prog.title}`));
    if (prog.dailyNote) $('xpGainPanel').append(el('div', 'xp-note', prog.dailyNote));
    if (prog.leveledUp) {
      setTimeout(() => toast(`⭐ LEVEL UP! You're now level ${prog.level} — ${prog.title}`, 'success', 4000), 900);
      state.socket.emit('track', { event: 'level_up' });
    }
    prog.unlocked.forEach((a, i) => setTimeout(() => toast(`🔓 New avatar unlocked: ${a}`, 'success', 4000), 1800 + i * 800));
  }
  if (data.autoReturnMs) $('xpGainPanel').append(el('div', 'xp-note', 'Next round starts automatically in a few seconds...'));
  $('revealSaboteurName').textContent = (data.saboteurName || 'Unknown') + (iWasSaboteur ? ' (you)' : '');
  $('revealSaboteurAvatar').textContent = (data.saboteurs || []).map(x => x.avatar).join('') || data.saboteurAvatar || '🦹';

  $('revealSafeSequence').textContent = (data.safeSequence || []).join(' ➔ ').toUpperCase() || '—';
  $('revealForbiddenWire').textContent = (data.forbiddenWires || []).join(', ').toUpperCase() || '—';

  const history = (data.cutHistory || []).map(cut => {
    const row = el('div', `replay-row ${cut.correct ? 'ok' : 'bad'}`);
    row.append(
      document.createTextNode(cut.correct ? '🟢 ' : '🔴 '),
      el('strong', '', cut.cutByName),
      document.createTextNode(' cut '),
      el('strong', '', cut.wire.toUpperCase()),
      document.createTextNode(cut.correct ? ' (safe)' : ' (wrong)')
    );
    return row;
  });
  if (history.length === 0) history.push(el('div', 'replay-row muted', 'No wires were cut.'));
  $('revealCutHistory').replaceChildren(...history);

  const players = [...(data.players || [])].sort((a, b) => b.score - a.score);
  $('scoreboardList').replaceChildren(...players.map((p, i) => {
    const card = el('div', 'score-card');
    if (p.id === state.socket.id) card.classList.add('is-me');
    if ((data.saboteurIds || [data.saboteurId]).includes(p.id)) card.classList.add('was-saboteur');
    card.append(
      el('span', '', `${i === 0 && p.score > 0 ? '🏆 ' : ''}${p.avatar} ${p.name}`),
      el('strong', 'text-amber', `${p.score} PTS`)
    );
    return card;
  }));

  updateRematchControls();
}

function updateRematchControls() {
  if (!state.currentRoom) return;
  state.isHost = state.currentRoom.hostId === state.socket.id;
  const auto = state.currentRoom.mode === 'quick';
  $('rematchBtn').classList.toggle('hidden', !state.isHost || auto);
  $('rematchWaitNote').classList.toggle('hidden', state.isHost || auto);
}

/* =========================================================
   Chat
   ========================================================= */
function addSystemMessage(message) {
  addChatMessage({ message, isSystem: true });
}

// No-chat mode (?nochat=1 or window.NO_CHAT): for kid-safe portals. Typing is disabled and other
// players' free text is hidden; quick callouts, bot clues and system messages still show.
let NO_CHAT = Boolean(window.NO_CHAT) || new URLSearchParams(location.search).get('nochat') === '1';
if (NO_CHAT) document.documentElement.classList.add('no-chat');
function setNoChat(on) {
  NO_CHAT = Boolean(window.NO_CHAT) || new URLSearchParams(location.search).get('nochat') === '1' || Boolean(on);
  document.documentElement.classList.toggle('no-chat', NO_CHAT);
}

function addChatMessage({ senderName = '', senderAvatar = '', message = '', isQuickCallout = false, isSystem = false, isBot = false }) {
  const container = $('chatMessages');
  if (!container) return;
  if (NO_CHAT && !isQuickCallout && !isSystem && !isBot) return;

  const div = el('div', `chat-msg${isQuickCallout ? ' quick-callout' : ''}${isSystem ? ' system' : ''}`);
  if (isSystem) {
    div.append(el('span', 'text-dim', `⚙️ ${message}`));
  } else {
    div.append(el('span', 'chat-sender', `${senderAvatar} ${senderName}:`), document.createTextNode(` ${message}`));
  }

  const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 40;
  container.appendChild(div);
  while (container.children.length > 80) container.firstChild.remove();
  if (nearBottom) container.scrollTop = container.scrollHeight;
}

/* =========================================================
   Online count
   ========================================================= */
let onlineTimer = null;
async function refreshOnlineCount() {
  clearTimeout(onlineTimer);
  if (currentView !== 'home') return;
  try {
    const res = await fetch(`${SERVER_URL}/api/stats`, { cache: 'no-store' });
    const { players = 0 } = await res.json();
    $('onlineCountLabel').textContent = players > 0
      ? `${players} player${players === 1 ? '' : 's'} online now`
      : 'Jump into a public game';
  } catch { /* offline — keep default label */ }
  onlineTimer = setTimeout(refreshOnlineCount, 20000);
}

/* =========================================================
   UI wiring
   ========================================================= */
function getName() {
  return state.playerName || randomAgentName();
}

async function runAction(btn, event, payload, onSuccess) {
  sound.click();
  setBusy(btn, true);
  const res = await emitAck(event, payload);
  setBusy(btn, false);
  if (res.success) onSuccess(res);
  else {
    sound.error();
    toast(res.error || 'Something went wrong.', 'error');
  }
}

function setupUI() {
  document.body.dataset.view = 'home';

  // Sound
  const soundBtn = $('soundToggleBtn');
  if (storage.get('ds_muted') === '1') sound.enabled = false;
  const syncSoundBtn = () => {
    soundBtn.classList.toggle('muted', !sound.enabled);
    soundBtn.setAttribute('aria-pressed', String(sound.enabled));
    soundBtn.setAttribute('aria-label', sound.enabled ? 'Mute sound' : 'Unmute sound');
  };
  syncSoundBtn();
  soundBtn.addEventListener('click', () => {
    sound.toggle();
    storage.set('ds_muted', sound.enabled ? '0' : '1');
    syncSoundBtn();
    sound.click();
  });

  // Avatar picker
  const avatarButtons = document.querySelectorAll('#avatarPicker .avatar-pod');
  const selectAvatar = (avatar) => {
    avatarButtons.forEach(b => {
      const on = b.dataset.avatar === avatar;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    const shown = $('loadoutAvatar');
    if (shown) shown.textContent = avatar;
  };
  selectAvatar(state.playerAvatar);
  renderProfile();
  avatarButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      if (!progress.isAvatarUnlocked(btn.dataset.avatar)) {
        sound.error();
        toast(`🔒 Reach level ${progress.unlockLevel(btn.dataset.avatar)} to unlock ${btn.dataset.avatar}`, 'info');
        return;
      }
      sound.click();
      state.playerAvatar = btn.dataset.avatar;
      storage.set('ds_avatar', state.playerAvatar);
      selectAvatar(state.playerAvatar);
    });
  });

  // Clue language
  const langPills = document.querySelectorAll('#langSwitch .switch-pill');
  const syncLang = () => langPills.forEach(p => {
    const on = p.dataset.lang === state.lang;
    p.classList.toggle('active', on);
    p.setAttribute('aria-pressed', String(on));
  });
  syncLang();
  langPills.forEach(p => p.addEventListener('click', () => {
    sound.click();
    state.lang = p.dataset.lang;
    storage.set('ds_lang', state.lang);
    syncLang();
  }));

  // Name
  const nameInput = $('playerNameInput');
  nameInput.value = state.playerName;
  nameInput.addEventListener('input', () => {
    state.playerName = nameInput.value.trim().slice(0, 16);
    storage.set('ds_name', state.playerName);
  });
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('quickPlayBtn').click();
  });

  // Quick play
  const quickBtn = $('quickPlayBtn');
  quickBtn.addEventListener('click', () => {
    runAction(quickBtn, 'quick_match', { playerName: getName(), avatar: state.playerAvatar, lang: state.lang }, (res) => {
      enterRoom(res.room);
      toast(res.isNew ? 'Squad created! Match auto-starts in 20s — bots fill empty seats.' : 'Squad found!', 'success', 4000);
    });
  });

  // Practice vs bots
  const practiceBtn = $('practiceBtn');
  practiceBtn.addEventListener('click', () => {
    runAction(practiceBtn, 'practice_match', { playerName: getName(), avatar: state.playerAvatar, lang: state.lang }, (res) => {
      enterRoom(res.room);
      toast('Practice squad ready — mission starting!', 'success', 2000);
    });
  });

  // Daily bomb
  const dailyBtn = $('dailyBtn');
  dailyBtn.addEventListener('click', () => {
    runAction(dailyBtn, 'daily_match', { playerName: getName(), avatar: state.playerAvatar, lang: state.lang }, (res) => {
      enterRoom(res.room);
      toast("📅 Today's bomb — same for everyone. You are a defuser; one bot is lying!", 'info', 4000);
    });
  });
  if (storage.get('ds_tutorial') !== 'done' && progress.data.games === 0) {
    practiceBtn.classList.add('pulse-hint');
    $('practiceSub').textContent = 'New here? Start with this';
  }

  // Tutorial controls
  $('coachNext').addEventListener('click', () => { sound.click(); coach.next(); });
  $('coachSkip').addEventListener('click', () => { sound.click(); coach.skip(); });

  // Share
  $('shareResultBtn').addEventListener('click', () => { sound.click(); shareResult(); });
  // Ask happy players for an itch.io rating (ratings drive itch.io ranking). Portals like Poki forbid outbound links, so hide it there.
  const rateLink = $('rateItchLink');
  if (rateLink) {
    if (NO_CHAT || !window.PROMO_URL || platform.active) rateLink.remove();
    else rateLink.href = window.PROMO_URL;
  }
  $('whatsappInviteBtn').addEventListener('click', () => state.socket.emit('track', { event: 'share_invite' }));
  $('discordInviteBtn').addEventListener('click', async () => {
    sound.click();
    const text = `💣 **DEFUSE: SABOTEUR** — join my squad!\nRoom code: **${state.currentRoom.code}**\n${inviteUrl()}`;
    state.socket.emit('track', { event: 'share_invite' });
    toast((await copyText(text)) ? 'Discord invite copied — paste it in your server! 💬' : `Room code: ${state.currentRoom.code}`, 'success');
  });

  // Privacy pills (home)
  const homePrivPills = document.querySelectorAll('#homePrivacySwitch .switch-pill');
  homePrivPills.forEach(pill => {
    pill.addEventListener('click', () => {
      sound.click();
      state.createPrivacy = pill.dataset.privacy;
      homePrivPills.forEach(p => {
        const on = p === pill;
        p.classList.toggle('active', on);
        p.setAttribute('aria-pressed', String(on));
      });
    });
  });

  // Create room
  const createBtn = $('createRoomBtn');
  createBtn.addEventListener('click', () => {
    runAction(createBtn, 'create_room', {
      playerName: getName(),
      avatar: state.playerAvatar,
      isPublic: state.createPrivacy === 'public',
      lang: state.lang
    }, (res) => enterRoom(res.room));
  });

  // Join by code
  const codeInput = $('joinRoomCodeInput');
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  });
  $('joinRoomForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = codeInput.value.trim().toUpperCase();
    if (code.length !== 4) {
      sound.error();
      codeInput.classList.remove('shake');
      void codeInput.offsetWidth;
      codeInput.classList.add('shake');
      toast('Enter the 4-character room code.', 'error');
      return;
    }
    joinRoom(code, $('joinRoomBtn'));
  });

  // Invite link from URL
  try {
    const roomParam = new URLSearchParams(window.location.search).get('room');
    if (roomParam) {
      codeInput.value = roomParam.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      toast(`Invite to squad ${codeInput.value} — enter your name and press JOIN!`, 'info', 5000);
    }
  } catch { /* ignore */ }

  // Lobby controls
  $('leaveRoomBtn').addEventListener('click', leaveRoom);
  $('debriefLeaveBtn').addEventListener('click', leaveRoom);
  $('copyInviteLinkBtn').addEventListener('click', () => { sound.click(); copyInviteLink(); });

  const bindSetting = (selector, key, parse) => {
    const pills = document.querySelectorAll(selector);
    pills.forEach(pill => {
      pill.addEventListener('click', () => {
        if (!state.isHost) return;
        sound.click();
        pills.forEach(p => p.classList.toggle('active', p === pill));
        state.socket.emit('update_settings', { [key]: parse(pill.dataset.val) });
      });
    });
  };
  bindSetting('#durationSwitchGroup .switch-pill', 'roundDuration', v => parseInt(v, 10));
  bindSetting('#wiresSwitchGroup .switch-pill', 'wireCount', v => parseInt(v, 10));
  bindSetting('#lobbyPrivacySwitchGroup .switch-pill', 'isPublic', v => v === 'public');
  bindSetting('#saboteurSwitchGroup .switch-pill', 'saboteurCount', v => parseInt(v, 10));
  bindSetting('#engineerSwitchGroup .switch-pill', 'engineer', v => v === 'on');

  const startBtn = $('startMissionBtn');
  startBtn.addEventListener('click', () => runAction(startBtn, 'start_game', {}, () => {}));

  // Public rooms modal
  const modal = $('publicRoomsModal');
  const openModal = () => {
    sound.click();
    modal.classList.remove('hidden');
    fetchAndRenderPublicRooms();
    $('closePublicRoomsBtn').focus();
  };
  const closeModal = () => {
    modal.classList.add('hidden');
    $('openPublicRoomsBtn').focus();
  };
  $('openPublicRoomsBtn').addEventListener('click', openModal);
  $('closePublicRoomsBtn').addEventListener('click', () => { sound.click(); closeModal(); });
  $('refreshPublicRoomsBtn').addEventListener('click', () => { sound.click(); fetchAndRenderPublicRooms(); });
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeModal();
  });

  // Chat
  const chatInput = $('chatInput');
  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const msg = chatInput.value.trim();
    if (!msg || NO_CHAT) return;
    state.socket.emit('send_chat', { message: msg, isQuickCallout: false });
    chatInput.value = '';
  });

  document.querySelectorAll('#calloutRow .callout-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      sound.click();
      state.socket.emit('send_chat', { message: btn.dataset.callout, isQuickCallout: true });
    });
  });

  // Rematch
  const rematchBtn = $('rematchBtn');
  rematchBtn.addEventListener('click', () => {
    sound.click();
    state.socket.emit('request_rematch');
  });

  // Connection retry
  $('connectionRetryBtn').addEventListener('click', () => {
    if (state.socket) state.socket.connect();
  });

  // Unlock audio on first interaction (browser autoplay policy)
  const unlock = () => { sound.init(); window.removeEventListener('pointerdown', unlock); };
  window.addEventListener('pointerdown', unlock);
}

function joinRoom(code, btn) {
  runAction(btn, 'join_room', { roomCode: code, playerName: getName(), avatar: state.playerAvatar, lang: state.lang }, (res) => {
    $('publicRoomsModal').classList.add('hidden');
    enterRoom(res.room);
  });
}

function leaveRoom() {
  sound.click();
  if (state.currentRoom && state.socket) state.socket.emit('leave_room');
  resetToHome();
}

async function fetchAndRenderPublicRooms() {
  const list = $('publicRoomsList');
  list.replaceChildren(el('div', 'empty-rooms-notice', 'Scanning for active public squads...'));

  const res = await emitAck('get_public_rooms', {});
  if (!res.success || !res.rooms || res.rooms.length === 0) {
    const notice = el('div', 'empty-rooms-notice');
    notice.append(
      document.createTextNode('No public squads active right now.'),
      el('br'),
      document.createTextNode('Create one or hit Quick Play to start a new lobby!')
    );
    list.replaceChildren(notice);
    return;
  }

  list.replaceChildren(...res.rooms.map(r => {
    const item = el('div', 'room-browse-item');
    const left = el('div', 'browse-item-left');
    const meta = el('div');
    meta.append(el('span', 'browse-room-code', r.code), el('span', 'browse-host-name', `Host: ${r.hostName}`));
    left.append(el('span', 'browse-avatar', r.hostAvatar), meta);

    const right = el('div', 'browse-item-right');
    const joinBtn = el('button', 'btn-browse-join', 'JOIN');
    joinBtn.type = 'button';
    joinBtn.addEventListener('click', () => joinRoom(r.code, joinBtn));
    const countLabel = `${r.playerCount} player${r.playerCount === 1 ? '' : 's'}${r.botCount ? ` + ${r.botCount} bot${r.botCount === 1 ? '' : 's'}` : ''}`;
    right.append(el('span', 'browse-count-pill', countLabel), joinBtn);

    item.append(left, right);
    return item;
  }));
}

/* =========================================================
   Boot
   ========================================================= */
/* =========================================================
   Home page polish: loadout popover, hero timer, scroll FX
   ========================================================= */
function setupHomeFx() {
  const btn = $('loadoutBtn');
  const panel = $('loadoutPanel');
  if (btn && panel) {
    btn.addEventListener('click', () => {
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      sound.click();
    });
  }

  // Topbar turns solid once the page scrolls
  const topbar = document.querySelector('.topbar');
  const onScroll = () => topbar && topbar.classList.toggle('scrolled', window.scrollY > 24);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Reveal sections as they scroll into view
  if ('IntersectionObserver' in window) {
    document.documentElement.classList.add('js-reveal');
    const io = new IntersectionObserver((entries) => {
      entries.forEach(e => {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    document.querySelectorAll('[data-reveal]').forEach(n => io.observe(n));
  }

  // Which page this tab shows: the one-screen home, or the modes list (opened in a new tab)
  const page = new URLSearchParams(window.location.search).get('page') === 'modes' ? 'modes' : 'home';
  document.body.dataset.page = page;
  if (page === 'modes') document.title = 'Game modes · DEFUSE: SABOTEUR';

  // Live bomb: ticking clock with centiseconds, blows up on Quick Play / More modes
  const rig = $('bombRig');
  const timer = $('heroTimer');
  const cs = $('heroCs');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ROUND = 45000;
  let deadline = performance.now() + ROUND;
  let blasting = false;
  let lastText = '';

  const rigVisible = () => rig && page === 'home' && currentView === 'home' && rig.offsetParent !== null;

  function blast(after) {
    if (blasting) return;
    if (calm || !rigVisible()) { if (after) after(); return; }
    blasting = true;
    rig.classList.remove('rearm', 'rig-urgent');
    rig.classList.add('blasting');
    if (timer && cs) { timer.textContent = '00'; cs.textContent = '00'; lastText = ''; }
    const r = rig.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    particles.createSparks(cx, cy, 80, '#ff7a1a');
    particles.createSparks(cx, cy, 40, '#ffd04a');
    particles.createSparks(cx, cy, 30, '#ff2a2a');
    particles.shakeScreen(16, 650);
    sound.explosion();
    if (navigator.vibrate) navigator.vibrate([60, 40, 120]);
    const flash = document.createElement('div');
    flash.className = 'explosion-flash';
    document.body.appendChild(flash);
    setTimeout(() => flash.remove(), 900);
    if (after) setTimeout(after, 950);
    setTimeout(() => {
      rig.classList.remove('blasting');
      rig.classList.add('rearm');
      deadline = performance.now() + ROUND;
      blasting = false;
    }, 1800);
  }

  const camClock = $('camClock');
  if (camClock) {
    const tickClock = () => { camClock.textContent = new Date().toTimeString().slice(0, 8); };
    tickClock();
    setInterval(tickClock, 1000);
  }

  if (rig && timer && !calm) {
    const frame = (now) => {
      if (!blasting && currentView === 'home') {
        const ms = Math.max(0, deadline - now);
        const text = String(Math.floor(ms / 1000)).padStart(2, '0');
        const centi = String(Math.floor((ms % 1000) / 10)).padStart(2, '0');
        if (text !== lastText) { timer.textContent = text; lastText = text; }
        cs.textContent = centi;
        rig.classList.toggle('rig-urgent', ms < 10000);
        if (ms <= 0) blast(null);
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  // Intercept the hero buttons so the bomb goes off first
  document.addEventListener('click', (e) => {
    const target = e.target.closest('#quickPlayBtn, #moreModesBtn, .guide-link');
    if (!target || target.dataset.blasted === '1' || blasting || calm || !rigVisible()) return;
    if (target.id === 'quickPlayBtn' && (target.disabled || target.classList.contains('is-disabled'))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    blast(() => {
      if (target.tagName === 'A') {
        window.location.href = target.href;
      } else {
        target.dataset.blasted = '1';
        target.click();
        delete target.dataset.blasted;
      }
    });
  }, true);
}

/** CrazyGames: chat setting, usernames, invite links and Instant Multiplayer. No-op elsewhere. */
async function setupPlatform() {
  await platform.init();
  if (!platform.active) return;
  setNoChat(platform.disableChat);
  platform.onSettingsChange((settings) => setNoChat(settings.disableChat));
  if (platform.username && !storage.get('ds_name')) {
    state.playerName = platform.username.slice(0, 16);
    const nameInput = $('playerNameInput');
    if (nameInput) nameInput.value = state.playerName;
  }
  const rateLink = $('rateItchLink');
  if (rateLink) rateLink.remove();
  platform.onJoinRoom((code) => {
    if (state.currentRoom && state.currentRoom.code === code) return;
    if (state.currentRoom && state.socket) state.socket.emit('leave_room');
    state.currentRoom = null;
    joinRoom(code, null);
  });
}

/** Runs once after the first socket connection: join an invited room, or open a private room for Instant Multiplayer. */
function handlePlatformLaunch() {
  if (!platform.active || state.currentRoom) return;
  const code = platform.inviteRoomCode();
  if (code && code.length === 4) {
    joinRoom(code, null);
    return;
  }
  if (platform.instantMultiplayer) {
    runAction(null, 'create_room', { playerName: getName(), avatar: state.playerAvatar, isPublic: false, lang: state.lang }, (res) => enterRoom(res.room));
  }
}

async function boot() {
  setupUI();
  setupHomeFx();
  setConnectionStatus('connecting');
  const platformReady = setupPlatform();
  try {
    await loadSocketIo();
    initSocket();
    await platformReady;
    if (state.socket.connected) handlePlatformLaunch();
    else state.socket.once('connect', handlePlatformLaunch);
  } catch {
    setConnectionStatus('offline');
    showOverlay(true, 'CANNOT REACH SERVER', 'Check your internet connection, then reload the page.', false);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
