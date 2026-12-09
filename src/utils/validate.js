// Input sanitisation helpers for untrusted socket payloads.

// Base avatars + ones players unlock by levelling up (cosmetic only)
export const ALLOWED_AVATARS = ['🦊', '🤖', '🕵️', '💣', '⚡', '🦹', '🎯', '👾', '🧨', '👽', '🐉', '👑', '💀'];

const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩]/g;

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL_CHARS, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

// Basic profanity filter for chat and names (required by portals such as CrazyGames).
// Matches whole words and common stretched spellings ("fuuuck"); masked words keep their first letter.
const BLOCKED_WORDS = [
  'fuck', 'fucker', 'fucking', 'motherfucker', 'shit', 'bullshit', 'bitch', 'bastard', 'asshole', 'dick', 'cock',
  'pussy', 'cunt', 'whore', 'slut', 'fag', 'faggot', 'nigger', 'nigga', 'retard', 'rape', 'rapist', 'porn', 'sex',
  'penis', 'vagina', 'boobs', 'wanker', 'twat', 'prick', 'dildo', 'kys',
  'chutiya', 'chutiye', 'madarchod', 'behenchod', 'bhenchod', 'bhosdike', 'bhosdi', 'bhosda', 'gandu', 'gaand',
  'randi', 'harami', 'lauda', 'lavda', 'lund', 'chod', 'mc', 'bc'
];
const PROFANITY = new RegExp(
  `(^|[^a-z0-9])(${BLOCKED_WORDS.map(w => w.split('').map(c => `${c}+`).join('')).join('|')})(?=$|[^a-z0-9])`,
  'gi'
);

export function filterProfanity(text) {
  return text.replace(PROFANITY, (_, pre, word) => pre + word[0] + '*'.repeat(word.length - 1));
}

export function cleanName(value) {
  const name = filterProfanity(cleanText(value, 16));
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
  return filterProfanity(cleanText(value, 100));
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
