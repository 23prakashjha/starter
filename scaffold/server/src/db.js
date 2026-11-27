import { MongoClient } from 'mongodb';
import { config } from './config.js';
let client;
let dbPromise;
export async function getDb() {
    if (!dbPromise) {
        const nextClient = new MongoClient(config.mongoUrl, {
            maxPoolSize: 50,
            serverSelectionTimeoutMS: 5000,
        });
        dbPromise = (async () => {
            try {
                await nextClient.connect();
                const db = nextClient.db();
                client = nextClient;
                try {
                    await Promise.all([
                        db.collection('inbound_messages').createIndex({ workspace: 1, message_id: 1 }, { unique: true }),
                        db.collection('inbound_messages').createIndex({ workspace: 1, contact: 1, occurred_at: 1 }),
                        db.collection('conversations').createIndex({ workspace: 1, contact: 1 }, { unique: true }),
                        db.collection('outbound_messages').createIndex({ workspace: 1, client_ref: 1 }, { unique: true }),
                        db.collection('outbound_messages').createIndex({ status: 1, locked_at: 1 }),
                        db.collection('processed_events').createIndex({ event_id: 1 }, { unique: true }),
                        db.collection('ws_events').createIndex({ workspace: 1, seq: 1 }, { unique: true }),
                        db.collection('notes').createIndex({ workspace: 1, contact: 1, created_at: 1 }),
                        db.collection('sessions').createIndex({ sessionId: 1 }, { unique: true }),
                    ]);
                }
                catch (error) {
                    console.warn('Index initialization note:', error);
                }
                return db;
            }
            catch (error) {
                await nextClient.close().catch(() => {});
                throw error;
            }
        })().catch((error) => {
            dbPromise = undefined;
            throw error;
        });
    }
    return dbPromise;
}
export async function getCollections() {
    const db = await getDb();
    return {
        inboundMessages: db.collection('inbound_messages'),
        outboundMessages: db.collection('outbound_messages'),
        conversations: db.collection('conversations'),
        processedEvents: db.collection('processed_events'),
        wsEvents: db.collection('ws_events'),
        notes: db.collection('notes'),
        sessions: db.collection('sessions'),
    };
}
