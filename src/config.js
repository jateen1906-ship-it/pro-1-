import dotenv from 'dotenv';
dotenv.config();

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  
  // Redis configuration for horizontal clustering / Socket.io Redis adapter
  redis: {
    enabled: process.env.REDIS_ENABLED === 'true',
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
    url: process.env.REDIS_URL || undefined,
  },

  // Kafka configuration for telemetry / match analytics
  kafka: {
    enabled: process.env.KAFKA_ENABLED === 'true',
    clientId: process.env.KAFKA_CLIENT_ID || 'defuse-saboteur',
    brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
    topicMatchEvents: process.env.KAFKA_TOPIC_MATCH_EVENTS || 'bomb.match.events',
  },

  // Database configuration
  db: {
    enabled: process.env.DB_ENABLED === 'true',
    url: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/defuse_saboteur',
  },

  // Game defaults
  game: {
    defaultRoundTime: 45, // seconds
    minPlayers: 2,        // can test with 2, best with 3-8
    maxPlayers: 10,
    availableWires: ['red', 'blue', 'green', 'yellow', 'purple'],
    reconnectGraceMs: parseInt(process.env.RECONNECT_GRACE_MS || '20000', 10)
  },

  // Overload protection (defaults sized for a 512 MB free instance)
  limits: {
    maxConnections: parseInt(process.env.MAX_CONNECTIONS || '600', 10),
    maxRooms: parseInt(process.env.MAX_ROOMS || '250', 10),
    maxMemoryMb: parseInt(process.env.MAX_MEMORY_MB || '400', 10)
  }
};
