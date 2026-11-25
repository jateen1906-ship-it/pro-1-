import { config } from '../config.js';
import { Kafka } from 'kafkajs';

class KafkaProducerService {
  constructor() {
    this.producer = null;
    this.isConnected = false;
  }

  async init() {
    if (!config.kafka.enabled) {
      console.log('[Telemetry] Kafka is disabled. Event telemetry logging to local console.');
      return;
    }

    try {
      const kafka = new Kafka({
        clientId: config.kafka.clientId,
        brokers: config.kafka.brokers
      });

      this.producer = kafka.producer();
      await this.producer.connect();
      this.isConnected = true;
      console.log('[Kafka] Producer connected successfully to brokers:', config.kafka.brokers);
    } catch (err) {
      console.warn('[Kafka] Connection failed. Fallback to in-memory logging:', err.message);
    }
  }

  async emitMatchEvent(eventType, payload) {
    const event = {
      eventType,
      payload,
      timestamp: new Date().toISOString()
    };

    if (this.isConnected && this.producer) {
      try {
        await this.producer.send({
          topic: config.kafka.topicMatchEvents,
          messages: [{ key: payload.roomCode || 'global', value: JSON.stringify(event) }]
        });
      } catch (err) {
        console.error('[Kafka] Error publishing event:', err.message);
      }
    } else {
      // Dev log
      console.log(`[EventStream -> ${eventType}]`, payload);
    }
  }
}

export const kafkaProducer = new KafkaProducerService();
