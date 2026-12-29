import {
  RATE_LIMIT_LOCKOUT_MS,
  RATE_LIMIT_MAX_ATTEMPTS,
  RATE_LIMIT_WINDOW_MS,
} from './config.mjs';
import { hashWithSecret } from './crypto.mjs';

export function getIpHash(ip, secret) {
  return hashWithSecret(`ip:${ip}`, secret);
}

export async function checkRateLimit(db, ip, secret, now = Date.now()) {
  const ipHash = getIpHash(ip, secret);
  const result = await db.execute({
    sql: 'SELECT attempts, window_start, locked_until FROM login_attempts WHERE ip_hash = ?',
    args: [ipHash],
  });

  if (result.rows.length === 0) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  const row = result.rows[0];
  const lockedUntil = row.locked_until === null ? null : Number(row.locked_until);

  if (lockedUntil !== null && lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export async function recordFailedAttempt(db, ip, secret, now = Date.now()) {
  const ipHash = getIpHash(ip, secret);
  const result = await db.execute({
    sql: 'SELECT attempts, window_start FROM login_attempts WHERE ip_hash = ?',
    args: [ipHash],
  });

  let attempts = 1;
  let windowStart = now;

  if (result.rows.length > 0) {
    const row = result.rows[0];
    const prevStart = Number(row.window_start);
    if (now - prevStart < RATE_LIMIT_WINDOW_MS) {
      attempts = Number(row.attempts) + 1;
      windowStart = prevStart;
    }
  }

  const lockedUntil =
    attempts >= RATE_LIMIT_MAX_ATTEMPTS ? now + RATE_LIMIT_LOCKOUT_MS : null;

  await db.execute({
    sql: `INSERT INTO login_attempts (ip_hash, attempts, window_start, locked_until)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(ip_hash) DO UPDATE SET
            attempts = excluded.attempts,
            window_start = excluded.window_start,
            locked_until = excluded.locked_until`,
    args: [ipHash, attempts, windowStart, lockedUntil],
  });

  return {
    attempts,
    lockedUntil,
  };
}

export async function clearRateLimit(db, ip, secret) {
  const ipHash = getIpHash(ip, secret);
  await db.execute({
    sql: 'DELETE FROM login_attempts WHERE ip_hash = ?',
    args: [ipHash],
  });
}

export async function purgeStaleAttempts(db, now = Date.now()) {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const result = await db.execute({
    sql: `DELETE FROM login_attempts
          WHERE window_start <= ? AND (locked_until IS NULL OR locked_until <= ?)`,
    args: [cutoff, now],
  });
  return result.rowsAffected;
}
