import { sound } from './audio.js';
import { particles } from './particles.js';

// Game Client State
const state = {
  socket: null,
  playerId: null,
  playerName: localStorage.getItem('tts_name') || '',
  playerAvatar: localStorage.getItem('tts_avatar') || '🦊',
  createPrivacy: 'public',
  currentRoom: null,
  myRole: null,
  isSaboteur: false,
  myClues: [],
  truthIntel: null,
  isHost: false,
  timerValue: 45
};

// DOM Elements
const views = {
  home: document.getElementById('viewHome'),
  lobby: document.getElementById('viewLobby'),
  briefing: document.getElementById('viewBriefing'),
  playing: document.getElementById('viewPlaying'),
  ended: document.getElementById('viewEnded')
};

// Switch Views
function showView(viewKey) {
  Object.keys(views).forEach(key => {
    views[key].classList.toggle('active', key === viewKey);
  });
}

// Initialize Socket.io Connection
function initSocket() {
  // If hosted on itch.io or external CDN, point to your backend server URL
  const backendUrl = window.SERVER_URL || undefined;

  state.socket = io(backendUrl, {
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 1000
  });

  const connectionBadge = document.getElementById('connectionBadge');

  state.socket.on('connect', () => {
    state.playerId = state.socket.id;
    if (connectionBadge) {
      connectionBadge.textContent = 'ONLINE';
      connectionBadge.className = 'badge badge-connected';
    }
    console.log('[Socket] Connected with ID:', state.playerId);
    
    // Check if URL has ?room=CODE
    const urlParams = new URLSearchParams(window.location.search);
    const roomParam = urlParams.get('room');
    if (roomParam && views.home.classList.contains('active')) {
      const codeInput = document.getElementById('joinRoomCodeInput');
      if (codeInput) codeInput.value = roomParam.toUpperCase();
    }
  });

  state.socket.on('disconnect', () => {
    if (connectionBadge) {
      connectionBadge.textContent = 'OFFLINE';
      connectionBadge.className = 'badge badge-disconnected';
    }
  });

  // Player Joined
  state.socket.on('player_joined', ({ player, room }) => {
    state.currentRoom = room;
    updateLobbyUI();
    sound.click();
    addChatMessage({
      senderName: 'SYSTEM',
      message: `${player.name} joined the squad.`,
      isSystem: true
    });
  });

  // Player Left
  state.socket.on('player_left', ({ playerName, room }) => {
    state.currentRoom = room;
    checkHostStatus();
    updateLobbyUI();
    addChatMessage({
      senderName: 'SYSTEM',
      message: `${playerName} disconnected from the squad.`,
      isSystem: true
    });
  });

  // Settings Updated
  state.socket.on('settings_updated', ({ settings }) => {
    if (state.currentRoom) {
      state.currentRoom.settings = settings;
    }
    const durationSelect = document.getElementById('settingDuration');
    const wiresSelect = document.getElementById('settingWires');
    if (durationSelect) durationSelect.value = settings.roundDuration;
    if (wiresSelect) wiresSelect.value = settings.wireCount;
  });

  // Role Assignment
  state.socket.on('role_assigned', (data) => {
    state.myRole = data.role;
    state.isSaboteur = data.isSaboteur;
    state.myClues = data.clues;
    state.truthIntel = data.truthIntel;

    renderRoleBriefing(data);
  });

  // Briefing Started (5-second countdown)
  state.socket.on('briefing_started', ({ countdown, activeWires }) => {
    showView('briefing');
    sound.urgentBeep();
    renderWires(activeWires);
  });

  state.socket.on('briefing_tick', ({ countdown }) => {
    const timerDisplay = document.getElementById('briefingTimerDisplay');
    if (timerDisplay) timerDisplay.textContent = countdown;
    sound.urgentBeep();
  });

  // Game Started
  state.socket.on('game_started', ({ duration, activeWires, wireStatus }) => {
    showView('playing');
    state.timerValue = duration;
    updateClockDisplay(duration);
    renderWires(activeWires, wireStatus);
    
    // Update sidebar clues
    renderSidebarIntel();

    const ticker = document.getElementById('lastActionNotice');
    if (ticker) ticker.textContent = 'DEFUSAL ACTIVE: Cross-check rules before cutting!';

    const ledArmed = document.getElementById('ledArmed');
    const ledSafe = document.getElementById('ledSafe');
    if (ledArmed) ledArmed.classList.add('active');
    if (ledSafe) ledSafe.classList.remove('active');
  });

  // Clock Tick
  state.socket.on('clock_tick', ({ timer }) => {
    state.timerValue = timer;
    updateClockDisplay(timer);

    if (timer <= 10) {
      sound.urgentBeep();
    } else {
      sound.tick();
    }
  });

  // Wire Cut Event
  state.socket.on('wire_cut_event', ({ wire, cutByName, correct, wireStatus, cutsRemaining }) => {
    sound.wireCut();
    
    // Find wire element and trigger spark particles
    const wireEl = document.querySelector(`.wire-row[data-wire="${wire}"]`);
    if (wireEl) {
      wireEl.classList.add('cut');
      const rect = wireEl.getBoundingClientRect();
      particles.createSparks(rect.left + rect.width / 2, rect.top + rect.height / 2, 45, getWireHexColor(wire));
    }

    const ticker = document.getElementById('lastActionNotice');
    if (ticker) {
      if (correct) {
        ticker.innerHTML = `<span class="text-green">✓ ${cutByName} cut ${wire.toUpperCase()} (SAFE). ${cutsRemaining} cuts remaining!</span>`;
      } else {
        ticker.innerHTML = `<span class="text-red">⚠ ${cutByName} cut ${wire.toUpperCase()}! WRONG WIRE!</span>`;
      }
    }
  });

  // Game Ended
  state.socket.on('game_ended', (data) => {
    showView('ended');
    renderDebrief(data);
  });

  // Reset to Lobby
  state.socket.on('room_reset_lobby', ({ room }) => {
    state.currentRoom = room;
    checkHostStatus();
    updateLobbyUI();
    showView('lobby');
  });

  // Chat Received
  state.socket.on('new_chat', (msg) => {
    addChatMessage(msg);
  });
}

// Helpers
function getWireHexColor(color) {
  switch (color) {
    case 'red': return '#ff3344';
    case 'blue': return '#0099ff';
    case 'green': return '#00ff88';
    case 'yellow': return '#ffcc00';
    case 'purple': return '#bb44ff';
    default: return '#ffffff';
  }
}

function updateClockDisplay(seconds) {
  const display = document.getElementById('bombClockDisplay');
  const meter = document.getElementById('timerProgressFill');

  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  const formatted = `0${mins}:${secs < 10 ? '0' : ''}${secs}.00`;

  if (display) {
    display.textContent = formatted;
    if (seconds <= 10) {
      display.style.color = '#ff1122';
      display.style.textShadow = '0 0 30px rgba(255,17,34,0.9)';
    } else {
      display.style.color = 'var(--accent-red)';
      display.style.textShadow = '0 0 20px var(--accent-red-glow)';
    }
  }

  if (meter && state.currentRoom && state.currentRoom.settings) {
    const total = state.currentRoom.settings.roundDuration || 45;
    const pct = Math.max(0, (seconds / total) * 100);
    meter.style.width = `${pct}%`;
  }
}

function checkHostStatus() {
  if (!state.currentRoom) return;
  state.isHost = (state.currentRoom.hostId === state.socket.id);
  const hostPanel = document.getElementById('hostControlsPanel');
  const startBtn = document.getElementById('startMissionBtn');
  const waitNote = document.getElementById('lobbyWaitingNote');

  if (hostPanel) hostPanel.style.display = state.isHost ? 'block' : 'none';
  if (startBtn) startBtn.style.display = state.isHost ? 'inline-flex' : 'none';
  if (waitNote) waitNote.style.display = state.isHost ? 'block' : 'none';
}

function updateSettingsPills(settings) {
  if (!settings) return;
  const durationPills = document.querySelectorAll('#durationSwitchGroup .switch-pill');
  durationPills.forEach(pill => {
    pill.classList.toggle('active', parseInt(pill.dataset.val, 10) === parseInt(settings.roundDuration, 10));
  });

  const wirePills = document.querySelectorAll('#wiresSwitchGroup .switch-pill');
  wirePills.forEach(pill => {
    pill.classList.toggle('active', parseInt(pill.dataset.val, 10) === parseInt(settings.wireCount, 10));
  });

  const durationSelect = document.getElementById('settingDuration');
  const wiresSelect = document.getElementById('settingWires');
  if (durationSelect) durationSelect.value = settings.roundDuration;
  if (wiresSelect) wiresSelect.value = settings.wireCount;
}

function updateLobbyUI() {
  if (!state.currentRoom) return;
  checkHostStatus();

  const codeDisplay = document.getElementById('displayRoomCode');
  const countDisplay = document.getElementById('lobbyPlayerCount');
  const listContainer = document.getElementById('lobbyPlayerList');

  if (codeDisplay) codeDisplay.textContent = state.currentRoom.code;
  if (countDisplay) countDisplay.textContent = `${state.currentRoom.players.length} / 10 AGENTS IN LOBBY`;

  if (listContainer) {
    listContainer.innerHTML = '';
    
    // Render current active players
    state.currentRoom.players.forEach(p => {
      const card = document.createElement('div');
      card.className = 'player-pod-active';
      card.innerHTML = `
        <span class="pod-avatar">${p.avatar || '👤'}</span>
        <span class="pod-name">${p.name}</span>
        ${p.isHost ? '<span class="pod-host-pill">👑 HOST</span>' : '<span class="pod-ready-pill">READY</span>'}
      `;
      listContainer.appendChild(card);
    });

    // Fill remaining slots up to 10 with interactive "Invite Friend" pods
    const emptySlotsCount = Math.max(0, 10 - state.currentRoom.players.length);
    for (let i = 0; i < emptySlotsCount; i++) {
      const emptyPod = document.createElement('div');
      emptyPod.className = 'player-pod-empty';
      emptyPod.title = 'Click to copy invite link!';
      emptyPod.innerHTML = `
        <span class="empty-plus">+</span>
        <span class="empty-label">INVITE FRIEND</span>
      `;
      emptyPod.addEventListener('click', () => {
        sound.click();
        copyInviteLink();
      });
      listContainer.appendChild(emptyPod);
    }
  }

  // Update Settings UI
  if (state.currentRoom.settings) {
    updateSettingsPills(state.currentRoom.settings);
  }

  // Update Privacy Badge & Switch
  const isPub = (state.currentRoom.isPublic !== false);
  const privBadge = document.getElementById('lobbyPrivacyBadge');
  const privIcon = document.getElementById('lobbyPrivacyIcon');
  const privText = document.getElementById('lobbyPrivacyText');
  if (privBadge) privBadge.classList.toggle('private', !isPub);
  if (privIcon) privIcon.textContent = isPub ? '🌐' : '🔒';
  if (privText) privText.textContent = isPub ? 'PUBLIC ROOM' : 'PRIVATE ROOM';

  const lobbyPrivPills = document.querySelectorAll('#lobbyPrivacySwitchGroup .switch-pill');
  lobbyPrivPills.forEach(pill => {
    pill.classList.toggle('active', pill.dataset.val === (isPub ? 'public' : 'private'));
  });

  // Update URL without page refresh
  const newUrl = `${window.location.origin}${window.location.pathname}?room=${state.currentRoom.code}`;
  window.history.replaceState({ path: newUrl }, '', newUrl);
}

function renderRoleBriefing(data) {
  const roleCard = document.getElementById('roleCard');
  const roleBadge = document.getElementById('roleBadge');
  const roleTitle = document.getElementById('roleTitle');
  const roleObjective = document.getElementById('roleObjective');
  const clueList = document.getElementById('roleClueList');
  const truthBox = document.getElementById('roleTruthIntel');

  if (data.isSaboteur) {
    roleCard.className = 'role-card role-saboteur';
    roleBadge.textContent = '💀 TOP SECRET: INSIDE SABOTEUR';
    roleTitle.textContent = 'YOU ARE THE SABOTEUR';
    roleTitle.style.color = 'var(--accent-red)';
    roleObjective.textContent = data.objective;

    if (truthBox) {
      truthBox.classList.remove('hidden');
      truthBox.textContent = data.truthIntel || '';
    }
  } else {
    roleCard.className = 'role-card role-defuser';
    roleBadge.textContent = '🛡️ CLEARANCE: SQUAD DEFUSER';
    roleTitle.textContent = 'YOU ARE A DEFUSER';
    roleTitle.style.color = 'var(--accent-green)';
    roleObjective.textContent = data.objective;

    if (truthBox) truthBox.classList.add('hidden');
  }

  if (clueList) {
    clueList.innerHTML = '';
    data.clues.forEach(clue => {
      const p = document.createElement('p');
      p.style.marginBottom = '8px';
      p.innerHTML = `<strong>•</strong> ${clue}`;
      clueList.appendChild(p);
    });
  }
}

function renderWires(activeWires, wireStatus = {}) {
  const container = document.getElementById('wiresContainer');
  if (!container) return;
  container.innerHTML = '';

  activeWires.forEach(color => {
    const isCut = (wireStatus[color] === 'cut');
    const row = document.createElement('div');
    row.className = `wire-row ${isCut ? 'cut' : ''}`;
    row.dataset.wire = color;

    row.innerHTML = `
      <div class="wire-terminal"></div>
      <div class="wire-strand ${color}"></div>
      <span class="wire-label" style="color: ${getWireHexColor(color)}">${color.toUpperCase()} WIRE</span>
      <span class="wire-action-hint">✂️ CUT</span>
      <div class="wire-terminal"></div>
    `;

    row.addEventListener('click', () => {
      if (!row.classList.contains('cut')) {
        sound.click();
        state.socket.emit('cut_wire', { wireColor: color });
      }
    });

    container.appendChild(row);
  });
}

function renderSidebarIntel() {
  const pill = document.getElementById('sidebarRolePill');
  const content = document.getElementById('sidebarCluesContent');

  if (pill) {
    pill.textContent = state.isSaboteur ? 'SABOTEUR' : 'DEFUSER';
    pill.className = `role-pill ${state.isSaboteur ? 'saboteur' : ''}`;
  }

  if (content) {
    content.innerHTML = '';
    state.myClues.forEach(c => {
      const p = document.createElement('p');
      p.style.fontSize = '0.9rem';
      p.style.lineHeight = '1.4';
      p.style.marginBottom = '6px';
      p.innerHTML = `<strong>•</strong> ${c}`;
      content.appendChild(p);
    });

    if (state.isSaboteur && state.truthIntel) {
      const pTruth = document.createElement('p');
      pTruth.style.color = 'var(--accent-amber)';
      pTruth.style.fontSize = '0.8rem';
      pTruth.style.marginTop = '8px';
      pTruth.textContent = state.truthIntel;
      content.appendChild(pTruth);
    }
  }
}

function renderDebrief(data) {
  const banner = document.getElementById('debriefBanner');
  const title = document.getElementById('debriefTitle');
  const reason = document.getElementById('debriefReason');

  if (data.result === 'DEFUSED') {
    sound.defuseVictory();
    banner.className = 'debrief-banner victory';
    title.textContent = 'BOMB DEFUSED!';
    reason.textContent = data.reason;
  } else {
    sound.explosion();
    particles.shakeScreen(20, 800);
    banner.className = 'debrief-banner defeat';
    title.textContent = 'MISSION FAILED: BOOM!';
    reason.textContent = data.reason;
  }

  // Saboteur info
  const saboteurName = document.getElementById('revealSaboteurName');
  if (saboteurName) saboteurName.textContent = data.saboteurName;

  // Truth
  const seqEl = document.getElementById('revealSafeSequence');
  const forbEl = document.getElementById('revealForbiddenWire');
  if (seqEl) seqEl.textContent = data.safeSequence.join(' ➔ ').toUpperCase();
  if (forbEl) forbEl.textContent = data.forbiddenWires.join(', ').toUpperCase();

  // Cut History
  const historyList = document.getElementById('revealCutHistory');
  if (historyList) {
    historyList.innerHTML = '';
    data.cutHistory.forEach(cut => {
      const item = document.createElement('div');
      item.style.fontSize = '0.85rem';
      item.style.marginBottom = '4px';
      item.innerHTML = `${cut.correct ? '🟢' : '🔴'} <strong>${cut.cutByName}</strong> cut <strong>${cut.wire.toUpperCase()}</strong> (${cut.correct ? 'CORRECT' : 'FATAL ERROR'})`;
      historyList.appendChild(item);
    });
  }

  // Scoreboard
  const scoreGrid = document.getElementById('scoreboardList');
  if (scoreGrid && data.players) {
    scoreGrid.innerHTML = '';
    data.players.forEach(p => {
      const card = document.createElement('div');
      card.className = 'score-card';
      card.innerHTML = `
        <span>${p.avatar} ${p.name}</span>
        <strong class="text-amber">${p.score} PTS</strong>
      `;
      scoreGrid.appendChild(card);
    });
  }

  // Host Rematch Button
  const rematchBtn = document.getElementById('rematchBtn');
  if (rematchBtn) {
    rematchBtn.style.display = state.isHost ? 'inline-flex' : 'none';
  }
}

function addChatMessage({ senderName, senderAvatar = '', message, isQuickCallout = false, isSystem = false }) {
  const container = document.getElementById('chatMessages');
  if (!container) return;

  const div = document.createElement('div');
  div.className = `chat-msg ${isQuickCallout ? 'quick-callout' : ''}`;

  if (isSystem) {
    div.innerHTML = `<span class="text-dim">⚙️ [SYSTEM]: ${message}</span>`;
  } else {
    div.innerHTML = `<span class="chat-sender">${senderAvatar} ${senderName}:</span> ${message}`;
  }

  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

// Setup Event Listeners
function setupUI() {
  // Sound toggle
  const soundBtn = document.getElementById('soundToggleBtn');
  if (soundBtn) {
    soundBtn.addEventListener('click', () => {
      const on = sound.toggle();
      soundBtn.textContent = on ? '🔊' : '🔇';
    });
  }

  // Avatar Picker
  const avatarButtons = document.querySelectorAll('.avatar-btn, .avatar-pill');
  avatarButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      sound.click();
      avatarButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.playerAvatar = btn.dataset.avatar;
      localStorage.setItem('tts_avatar', state.playerAvatar);
    });
  });

  // Name Input Persistence
  const nameInput = document.getElementById('playerNameInput');
  if (nameInput) {
    if (state.playerName) nameInput.value = state.playerName;
    nameInput.addEventListener('input', (e) => {
      state.playerName = e.target.value.trim();
      localStorage.setItem('tts_name', state.playerName);
    });
  }

  // Quick Play (Matchmaking with Random Online Players)
  const quickPlayBtn = document.getElementById('quickPlayBtn');
  if (quickPlayBtn) {
    quickPlayBtn.addEventListener('click', () => {
      sound.click();
      const name = state.playerName || `Agent_${Math.floor(Math.random() * 9000 + 1000)}`;
      state.socket.emit('quick_match', { playerName: name, avatar: state.playerAvatar }, (res) => {
        if (res.success) {
          state.currentRoom = res.room;
          showView('lobby');
          updateLobbyUI();
        } else {
          alert('Matchmaking error: ' + res.error);
        }
      });
    });
  }

  // Home Privacy Switch Pills (Public vs Private)
  const homePrivPills = document.querySelectorAll('#homePrivacySwitch .switch-pill');
  homePrivPills.forEach(pill => {
    pill.addEventListener('click', () => {
      sound.click();
      homePrivPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      state.createPrivacy = pill.dataset.privacy;
    });
  });

  // Create Room
  const createBtn = document.getElementById('createRoomBtn');
  if (createBtn) {
    createBtn.addEventListener('click', () => {
      sound.click();
      const name = state.playerName || `Agent_${Math.floor(Math.random() * 9000 + 1000)}`;
      state.socket.emit('create_room', { 
        playerName: name, 
        avatar: state.playerAvatar,
        isPublic: (state.createPrivacy === 'public')
      }, (res) => {
        if (res.success) {
          state.currentRoom = res.room;
          showView('lobby');
          updateLobbyUI();
        } else {
          alert('Failed to create room: ' + res.error);
        }
      });
    });
  }

  // Join Room
  const joinBtn = document.getElementById('joinRoomBtn');
  const codeInput = document.getElementById('joinRoomCodeInput');
  if (joinBtn && codeInput) {
    joinBtn.addEventListener('click', () => {
      sound.click();
      const code = codeInput.value.trim().toUpperCase();
      if (!code || code.length !== 4) {
        alert('Please enter a valid 4-character room code.');
        return;
      }
      const name = state.playerName || `Agent_${Math.floor(Math.random() * 9000 + 1000)}`;
      state.socket.emit('join_room', { roomCode: code, playerName: name, avatar: state.playerAvatar }, (res) => {
        if (res.success) {
          state.currentRoom = res.room;
          showView('lobby');
          updateLobbyUI();
        } else {
          alert('Could not join: ' + res.error);
        }
      });
    });
  }

  // Copy Invite Link Helper
  window.copyInviteLink = function() {
    if (!state.currentRoom) return;
    const copyBtn = document.getElementById('copyInviteLinkBtn');
    const url = `${window.location.origin}${window.location.pathname}?room=${state.currentRoom.code}`;
    navigator.clipboard.writeText(url).then(() => {
      if (copyBtn) {
        copyBtn.textContent = '✓ LINK COPIED!';
        setTimeout(() => { copyBtn.textContent = '📋 COPY INVITE LINK'; }, 2000);
      }
    });
  };

  // Leave Room / Back Button
  const leaveBtn = document.getElementById('leaveRoomBtn');
  if (leaveBtn) {
    leaveBtn.addEventListener('click', () => {
      sound.click();
      if (state.currentRoom) {
        state.socket.emit('leave_room');
        state.currentRoom = null;
      }
      // Clean query parameter from URL
      const cleanUrl = `${window.location.origin}${window.location.pathname}`;
      window.history.replaceState({}, '', cleanUrl);
      showView('home');
    });
  }

  // Copy Invite Link Button
  const copyBtn = document.getElementById('copyInviteLinkBtn');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      sound.click();
      copyInviteLink();
    });
  }

  // Host Pill Switch Listeners
  const durationPills = document.querySelectorAll('#durationSwitchGroup .switch-pill');
  durationPills.forEach(pill => {
    pill.addEventListener('click', () => {
      if (!state.isHost) return;
      sound.click();
      const val = pill.dataset.val;
      durationPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      state.socket.emit('update_settings', { roundDuration: val });
    });
  });

  const wirePills = document.querySelectorAll('#wiresSwitchGroup .switch-pill');
  wirePills.forEach(pill => {
    pill.addEventListener('click', () => {
      if (!state.isHost) return;
      sound.click();
      const val = pill.dataset.val;
      wirePills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      state.socket.emit('update_settings', { wireCount: val });
    });
  });

  // Lobby Privacy Switch (Host controls public vs private visibility)
  const lobbyPrivPills = document.querySelectorAll('#lobbyPrivacySwitchGroup .switch-pill');
  lobbyPrivPills.forEach(pill => {
    pill.addEventListener('click', () => {
      if (!state.isHost) return;
      sound.click();
      const isPublic = (pill.dataset.val === 'public');
      lobbyPrivPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      state.socket.emit('update_settings', { isPublic });
    });
  });

  // Public Rooms Browser Modal
  const publicRoomsModal = document.getElementById('publicRoomsModal');
  const openPublicRoomsBtn = document.getElementById('openPublicRoomsBtn');
  const closePublicRoomsBtn = document.getElementById('closePublicRoomsBtn');
  const refreshPublicRoomsBtn = document.getElementById('refreshPublicRoomsBtn');

  function fetchAndRenderPublicRooms() {
    const listContainer = document.getElementById('publicRoomsList');
    if (!listContainer) return;
    listContainer.innerHTML = '<div class="empty-rooms-notice">Scanning for active public squads...</div>';

    state.socket.emit('get_public_rooms', (res) => {
      if (!res.success || !res.rooms || res.rooms.length === 0) {
        listContainer.innerHTML = '<div class="empty-rooms-notice">No public squads active right now.<br>Start one or click "Quick Play" to auto-match!</div>';
        return;
      }

      listContainer.innerHTML = '';
      res.rooms.forEach(r => {
        const item = document.createElement('div');
        item.className = 'room-browse-item';
        item.innerHTML = `
          <div class="browse-item-left">
            <span class="browse-avatar">${r.hostAvatar}</span>
            <div>
              <span class="browse-room-code">${r.code}</span>
              <span class="browse-host-name">Commander: ${r.hostName}</span>
            </div>
          </div>
          <div class="browse-item-right">
            <span class="browse-count-pill">${r.playerCount} / 10 Players</span>
            <button class="btn-browse-join" data-code="${r.code}">JOIN SQUAD</button>
          </div>
        `;

        item.querySelector('.btn-browse-join').addEventListener('click', () => {
          sound.click();
          if (publicRoomsModal) publicRoomsModal.classList.add('hidden');
          const name = state.playerName || `Agent_${Math.floor(Math.random() * 9000 + 1000)}`;
          state.socket.emit('join_room', { roomCode: r.code, playerName: name, avatar: state.playerAvatar }, (joinRes) => {
            if (joinRes.success) {
              state.currentRoom = joinRes.room;
              showView('lobby');
              updateLobbyUI();
            } else {
              alert('Could not join: ' + joinRes.error);
            }
          });
        });

        listContainer.appendChild(item);
      });
    });
  }

  if (openPublicRoomsBtn && publicRoomsModal) {
    openPublicRoomsBtn.addEventListener('click', () => {
      sound.click();
      publicRoomsModal.classList.remove('hidden');
      fetchAndRenderPublicRooms();
    });
  }

  if (closePublicRoomsBtn && publicRoomsModal) {
    closePublicRoomsBtn.addEventListener('click', () => {
      sound.click();
      publicRoomsModal.classList.add('hidden');
    });
  }

  if (refreshPublicRoomsBtn) {
    refreshPublicRoomsBtn.addEventListener('click', () => {
      sound.click();
      fetchAndRenderPublicRooms();
    });
  }

  // Settings Change
  const durationSelect = document.getElementById('settingDuration');
  const wiresSelect = document.getElementById('settingWires');
  if (durationSelect) {
    durationSelect.addEventListener('change', () => {
      state.socket.emit('update_settings', { roundDuration: durationSelect.value });
    });
  }
  if (wiresSelect) {
    wiresSelect.addEventListener('change', () => {
      state.socket.emit('update_settings', { wireCount: wiresSelect.value });
    });
  }

  // Start Mission
  const startBtn = document.getElementById('startMissionBtn');
  if (startBtn) {
    startBtn.addEventListener('click', () => {
      sound.click();
      state.socket.emit('start_game', {}, (res) => {
        if (!res.success) {
          alert(res.error || 'Failed to start.');
        }
      });
    });
  }

  // Chat Form
  const chatForm = document.getElementById('chatForm');
  const chatInput = document.getElementById('chatInput');
  if (chatForm && chatInput) {
    chatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const msg = chatInput.value.trim();
      if (!msg) return;
      state.socket.emit('send_chat', { message: msg, isQuickCallout: false });
      chatInput.value = '';
    });
  }

  // Quick Callouts
  const calloutButtons = document.querySelectorAll('.callout-btn, .chip');
  calloutButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      sound.click();
      const text = btn.dataset.callout;
      state.socket.emit('send_chat', { message: text, isQuickCallout: true });
    });
  });

  // Rematch
  const rematchBtn = document.getElementById('rematchBtn');
  if (rematchBtn) {
    rematchBtn.addEventListener('click', () => {
      sound.click();
      state.socket.emit('request_rematch');
    });
  }
}

// Bootstrap
window.addEventListener('DOMContentLoaded', () => {
  setupUI();
  initSocket();
});
