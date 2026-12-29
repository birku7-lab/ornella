import { createClient } from '@libsql/client';

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL,
    is_locked INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    auth_tag TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    delivered_at INTEGER,
    read_at INTEGER,
    delete_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_delete_at ON messages(delete_at)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    ip_hash TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL,
    window_start INTEGER NOT NULL,
    locked_until INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS user_credentials (
    user_id TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
];

let cachedDb = null;
let cachedUrl = null;
let schemaPromise = null;

export function createDatabaseClient(config) {
  return createClient({
    url: config.tursoDatabaseUrl,
    authToken: config.tursoAuthToken,
  });
}

export async function ensureSchema(db) {
  for (const sql of SCHEMA_STATEMENTS) {
    await db.execute(sql);
  }
}

export async function getDb(config) {
  if (!cachedDb || cachedUrl !== config.tursoDatabaseUrl) {
    cachedDb = createDatabaseClient(config);
    cachedUrl = config.tursoDatabaseUrl;
    schemaPromise = null;
  }

  if (!schemaPromise) {
    schemaPromise = ensureSchema(cachedDb).catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }

  await schemaPromise;
  return cachedDb;
}

export function setDbForTests(db, url) {
  cachedDb = db;
  cachedUrl = url;
  schemaPromise = null;
}
