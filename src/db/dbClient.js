import { config } from '../config.js';

class DbClientService {
  constructor() {
    this.matches = []; // In-memory buffer or database backing
    this.isConnected = false;
  }

  async init() {
    if (!config.db.enabled) {
      console.log('[Database] Database is in lightweight in-memory mode.');
      return;
    }

    try {
      // Ready for external DB connection (e.g. pg / prisma / mongoose)
      console.log('[Database] Connecting to external DB URL:', config.db.url);
      this.isConnected = true;
    } catch (err) {
      console.warn('[Database] DB connection fallback:', err.message);
    }
  }

  async recordMatch(matchData) {
    this.matches.push(matchData);
    if (this.matches.length > 500) this.matches.shift(); // keep last 500
    console.log(`[Database] Recorded match result: ${matchData.roomCode} - ${matchData.result}`);
  }

  getRecentMatches(limit = 10) {
    return this.matches.slice(-limit);
  }
}

export const dbClient = new DbClientService();
