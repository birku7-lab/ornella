import { IDLE_LOCK_MS, SESSION_TTL_MS } from './config.mjs';
import { generateSessionToken, hashWithSecret } from './crypto.mjs';

export function hashSessionToken(token, secret) {
  return hashWithSecret(`session:${token}`, secret);
}

export async function createSession(db, userId, secret, now = Date.now()) {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token, secret);
  const expiresAt = now + SESSION_TTL_MS;

  await db.execute({
    sql: `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_activity_at, is_locked)
          VALUES (?, ?, ?, ?, ?, 0)`,
    args: [tokenHash, userId, now, expiresAt, now],
  });

  return { token, tokenHash, userId, expiresAt, lastActivityAt: now };
}

export async function getSessionState(db, token, secret, now = Date.now()) {
  if (!token) {
    return { status: 'missing' };
  }

  const tokenHash = hashSessionToken(token, secret);
  const result = await db.execute({
    sql: `SELECT user_id, created_at, expires_at, last_activity_at, is_locked
          FROM sessions
          WHERE token_hash = ?`,
    args: [tokenHash],
  });

  if (result.rows.length === 0) {
    return { status: 'missing' };
  }

  const row = result.rows[0];
  const expiresAt = Number(row.expires_at);
  if (expiresAt <= now) {
    await db.execute({
      sql: 'DELETE FROM sessions WHERE token_hash = ?',
      args: [tokenHash],
    });
    return { status: 'expired' };
  }

  const lastActivityAt = Number(row.last_activity_at);
  const userId = String(row.user_id);
  const isLocked = Number(row.is_locked) === 1;
  const idleElapsed = now - lastActivityAt;

  if (isLocked || idleElapsed >= IDLE_LOCK_MS) {
    if (!isLocked) {
      await db.execute({
        sql: 'UPDATE sessions SET is_locked = 1 WHERE token_hash = ?',
        args: [tokenHash],
      });
    }
    return {
      status: 'locked',
      tokenHash,
      userId,
      expiresAt,
      lastActivityAt,
    };
  }

  return {
    status: 'active',
    tokenHash,
    userId,
    expiresAt,
    lastActivityAt,
    idleRemainingMs: IDLE_LOCK_MS - idleElapsed,
  };
}

export async function touchSessionActivity(db, tokenHash, now = Date.now()) {
  await db.execute({
    sql: 'UPDATE sessions SET last_activity_at = ? WHERE token_hash = ? AND is_locked = 0',
    args: [now, tokenHash],
  });
}

export async function lockSession(db, tokenHash) {
  await db.execute({
    sql: 'UPDATE sessions SET is_locked = 1 WHERE token_hash = ?',
    args: [tokenHash],
  });
}

export async function unlockSession(db, tokenHash, now = Date.now()) {
  await db.execute({
    sql: 'UPDATE sessions SET is_locked = 0, last_activity_at = ? WHERE token_hash = ?',
    args: [now, tokenHash],
  });
}

export async function deleteSession(db, tokenHash) {
  await db.execute({
    sql: 'DELETE FROM sessions WHERE token_hash = ?',
    args: [tokenHash],
  });
}

export async function deleteOtherSessionsForUser(db, userId, keepTokenHash) {
  await db.execute({
    sql: 'DELETE FROM sessions WHERE user_id = ? AND token_hash != ?',
    args: [userId, keepTokenHash],
  });
}

export async function purgeExpiredSessions(db, now = Date.now()) {
  const result = await db.execute({
    sql: 'DELETE FROM sessions WHERE expires_at <= ?',
    args: [now],
  });
  return result.rowsAffected;
}
