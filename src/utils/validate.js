// Input sanitisation helpers for untrusted socket payloads.

// Base avatars + ones players unlock by levelling up (cosmetic only)
export const ALLOWED_AVATARS = ['🦊', '🤖', '🕵️', '💣', '⚡', '🦹', '🎯', '👾', '🧨', '👽', '🐉', '👑', '💀'];

const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩]/g;

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL_CHARS, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function cleanName(value) {
  const name = cleanText(value, 16);
  return name || `Agent_${Math.floor(Math.random() * 9000 + 1000)}`;
}

export function cleanAvatar(value) {
  return ALLOWED_AVATARS.includes(value) ? value : ALLOWED_AVATARS[0];
}

export function cleanCode(value) {
  if (typeof value !== 'string') return '';
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
}

export function cleanLang(value) {
  return value === 'hi' ? 'hi' : 'en';
}

export function cleanChat(value) {
  return cleanText(value, 100);
}

/** Sliding-window limiter: allows `max` calls per `windowMs`. */
export function createRateLimiter(max, windowMs) {
  let hits = [];
  return () => {
    const now = Date.now();
    hits = hits.filter(t => now - t < windowMs);
    if (hits.length >= max) return false;
    hits.push(now);
    return true;
  };
}
