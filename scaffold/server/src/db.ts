import { MongoClient, type Db, type Collection } from 'mongodb';
import { config } from './config.js';
import type { InboundMessage, OutboundMessage, Conversation, Note, WsFrame } from './types.js';

let client: MongoClient | undefined;
let dbInstance: Db | undefined;
let initialized = false;

export async function getDb(): Promise<Db> {
  if (!client) {
    client = new MongoClient(config.mongoUrl, {
      maxPoolSize: 50,
      serverSelectionTimeoutMS: 5000,
    });
    await client.connect();
    dbInstance = client.db();
  }
  if (!initialized && dbInstance) {
    initialized = true;
    try {
      await Promise.all([
        dbInstance.collection('inbound_messages').createIndex({ workspace: 1, message_id: 1 }, { unique: true }),
        dbInstance.collection('inbound_messages').createIndex({ workspace: 1, contact: 1, occurred_at: 1 }),
        dbInstance.collection('conversations').createIndex({ workspace: 1, contact: 1 }, { unique: true }),
        dbInstance.collection('outbound_messages').createIndex({ workspace: 1, client_ref: 1 }, { unique: true }),
        dbInstance.collection('outbound_messages').createIndex({ status: 1, locked_at: 1 }),
        dbInstance.collection('processed_events').createIndex({ event_id: 1 }, { unique: true }),
        dbInstance.collection('ws_events').createIndex({ workspace: 1, seq: 1 }, { unique: true }),
        dbInstance.collection('notes').createIndex({ workspace: 1, contact: 1, created_at: 1 }),
        dbInstance.collection('sessions').createIndex({ sessionId: 1 }, { unique: true }),
      ]);
    } catch (e) {
      console.warn('Index initialization note:', e);
    }
  }
  return dbInstance!;
}

export async function getCollections() {
  const db = await getDb();
  return {
    inboundMessages: db.collection<InboundMessage>('inbound_messages'),
    outboundMessages: db.collection<OutboundMessage>('outbound_messages'),
    conversations: db.collection<Conversation>('conversations'),
    processedEvents: db.collection<{ event_id: string; processed_at: number }>('processed_events'),
    wsEvents: db.collection<WsFrame>('ws_events'),
    notes: db.collection<Note>('notes'),
    sessions: db.collection<{ sessionId: string; data: any; createdAt: number }>('sessions'),
  };
}
