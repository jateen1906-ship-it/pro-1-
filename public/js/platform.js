// CrazyGames SDK v3 integration (https://docs.crazygames.com/sdk/game/).
// The SDK is only loaded on CrazyGames domains, or locally with ?useLocalSdk=true. Everywhere else
// (own site, itch.io, Poki...) `platform.active` stays false and every method is a no-op. Outside CrazyGames
// the SDK would wait 7s at init and then throw on every call, so we never load it there.
const SDK_URL = 'https://sdk.crazygames.com/crazygames-sdk-v3.js';

function wantsCrazyGames() {
  try {
    if (window.PLATFORM === 'crazygames') return true;
    if (/(^|\.)crazygames\./i.test(location.hostname)) return true;
    if (document.referrer && /(^|\/\/|\.)crazygames\./i.test(new URL(document.referrer).hostname)) return true;
    return new URLSearchParams(location.search).get('useLocalSdk') === 'true';
  } catch {
    return false;
  }
}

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

let sdk = null;
let lastRoomKey = null;
let inGameplay = false;

function call(fn) {
  if (!sdk) return undefined;
  try {
    return fn(sdk.game);
  } catch (err) {
    console.warn('[CrazyGames SDK]', err);
    return undefined;
  }
}

export const platform = {
  active: false,
  disableChat: false,
  instantMultiplayer: false,
  /** Invite params the game was launched with, e.g. { room: 'KABM' }, or null. */
  inviteParams: null,
  username: null,

  async init() {
    if (!wantsCrazyGames()) return;
    try {
      await loadScript(SDK_URL);
      const s = window.CrazyGames && window.CrazyGames.SDK;
      if (!s) return;
      await s.init();
      if (s.environment !== 'crazygames' && s.environment !== 'local') return;
      sdk = s;
      this.active = true;
      this.disableChat = Boolean(s.game.settings && s.game.settings.disableChat);
      this.instantMultiplayer = Boolean(s.game.isInstantMultiplayer);
      this.inviteParams = s.game.inviteParams || null;
      try {
        const user = s.user && await s.user.getUser();
        this.username = (user && user.username) || null;
      } catch { /* not logged in */ }
    } catch (err) {
      console.warn('[CrazyGames SDK] init failed', err);
    }
  },

  /** Room code from an invite link (?room=CODE on CrazyGames), if any. */
  inviteRoomCode() {
    const p = this.inviteParams || {};
    const code = p.room || call(g => g.getInviteParam('room'));
    return typeof code === 'string' ? code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) : null;
  },

  gameplayStart() {
    if (inGameplay) return;
    inGameplay = true;
    call(g => g.gameplayStart());
  },

  gameplayStop() {
    if (!inGameplay) return;
    inGameplay = false;
    call(g => g.gameplayStop());
  },

  happytime() {
    call(g => g.happytime());
  },

  /** Tell CrazyGames which room the player is in so friends can join from the CrazyGames UI. */
  syncRoom(room) {
    if (!sdk) return;
    if (!room) {
      if (lastRoomKey !== null) call(g => g.leftRoom());
      lastRoomKey = null;
      return;
    }
    const soloMode = room.mode === 'practice' || room.mode === 'daily';
    const humans = (room.players || []).filter(p => !p.isBot).length;
    const isJoinable = !soloMode && room.state === 'LOBBY' && humans < (room.maxPlayers || 10);
    const key = `${room.code}:${isJoinable}`;
    if (key === lastRoomKey) return;
    lastRoomKey = key;
    call(g => g.updateRoom({ roomId: room.code, isJoinable, inviteParams: { room: room.code } }));
  },

  /** CrazyGames invite link for a room, or null when not on CrazyGames. */
  inviteLink(code) {
    const link = call(g => g.inviteLink({ room: code }));
    return typeof link === 'string' ? link : null;
  },

  /** Called with a room code when a friend invite is accepted while the game is already open. */
  onJoinRoom(cb) {
    call(g => g.addJoinRoomListener((params) => {
      const code = params && typeof params.room === 'string' ? params.room.toUpperCase().slice(0, 4) : null;
      if (code) cb(code);
    }));
  },

  onSettingsChange(cb) {
    call(g => g.addSettingsChangeListener((settings) => cb(settings || {})));
  }
};
