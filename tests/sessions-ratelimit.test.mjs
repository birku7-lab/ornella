import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  IDLE_LOCK_MS,
  RATE_LIMIT_MAX_ATTEMPTS,
  RATE_LIMIT_WINDOW_MS,
  SESSION_TTL_MS,
} from '../netlify/functions/lib/config.mjs';
import { getDb, setDbForTests } from '../netlify/functions/lib/db.mjs';
import {
  checkRateLimit,
  clearRateLimit,
  purgeStaleAttempts,
  recordFailedAttempt,
} from '../netlify/functions/lib/rate-limit.mjs';
import {
  createSession,
  deleteSession,
  getSessionState,
  hashSessionToken,
  lockSession,
  purgeExpiredSessions,
  touchSessionActivity,
  unlockSession,
} from '../netlify/functions/lib/sessions.mjs';
import { TEST_SECRET, createTestDb } from './helpers.mjs';

describe('db module', () => {
  it('initializes schema automatically and caches db per URL', async () => {
    const cfgA = { tursoDatabaseUrl: 'file::memory:', tursoAuthToken: '' };
    const db1 = await getDb(cfgA);
    const db2 = await getDb(cfgA);
    assert.equal(db1, db2);

    const cfgBad = { tursoDatabaseUrl: 'invalid://bad-url', tursoAuthToken: '' };
    setDbForTests(
      {
        execute: async () => {
          throw new Error('schema failed');
        },
      },
      cfgBad.tursoDatabaseUrl
    );
    await assert.rejects(() => getDb(cfgBad), /schema failed/);
    setDbForTests(null, null);
  });
});

describe('rate limit module', () => {
  it('tracks failed attempts, locks out at threshold, resets after window, and purges stale rows', async () => {
    const db = await createTestDb();
    const ip = '203.0.113.5';
    const base = 1_700_000_000_000;

    assert.deepEqual(await checkRateLimit(db, ip, TEST_SECRET, base), {
      allowed: true,
      retryAfterSeconds: 0,
    });

    for (let i = 1; i < RATE_LIMIT_MAX_ATTEMPTS; i += 1) {
      const res = await recordFailedAttempt(db, ip, TEST_SECRET, base + i * 1000);
      assert.equal(res.attempts, i);
      assert.equal(res.lockedUntil, null);
      assert.equal((await checkRateLimit(db, ip, TEST_SECRET, base + i * 1000)).allowed, true);
    }

    const locked = await recordFailedAttempt(db, ip, TEST_SECRET, base + 5000);
    assert.equal(locked.attempts, RATE_LIMIT_MAX_ATTEMPTS);
    assert.ok(locked.lockedUntil > base + 5000);

    const blocked = await checkRateLimit(db, ip, TEST_SECRET, base + 6000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);

    // After lockout expires, checkRateLimit allows again and a new failure resets attempts to 1
    const afterWindow = base + RATE_LIMIT_WINDOW_MS + 10_000;
    assert.equal((await checkRateLimit(db, ip, TEST_SECRET, afterWindow)).allowed, true);
    const resetAttempt = await recordFailedAttempt(db, ip, TEST_SECRET, afterWindow);
    assert.equal(resetAttempt.attempts, 1);

    // Purging stale rows removes expired attempt
    const purged = await purgeStaleAttempts(db, afterWindow + RATE_LIMIT_WINDOW_MS + 1);
    assert.equal(purged, 1);

    await recordFailedAttempt(db, ip, TEST_SECRET, afterWindow);
    await clearRateLimit(db, ip, TEST_SECRET);
    assert.equal((await checkRateLimit(db, ip, TEST_SECRET, afterWindow)).allowed, true);
  });
});

describe('sessions module', () => {
  it('stores only hashed tokens, enforces 30s idle lock without extending, and handles 12h expiry', async () => {
    const db = await createTestDb();
    const base = 1_700_000_000_000;

    assert.deepEqual(await getSessionState(db, null, TEST_SECRET, base), {
      status: 'missing',
    });
    assert.deepEqual(await getSessionState(db, 'unknown-token', TEST_SECRET, base), {
      status: 'missing',
    });

    const created = await createSession(db, 'user1', TEST_SECRET, base);
    const storedRows = await db.execute({
      sql: 'SELECT token_hash FROM sessions WHERE token_hash = ?',
      args: [hashSessionToken(created.token, TEST_SECRET)],
    });
    assert.equal(storedRows.rows.length, 1);
    assert.notEqual(created.token, created.tokenHash);

    // Active check does not update last_activity_at
    const s1 = await getSessionState(db, created.token, TEST_SECRET, base + 10_000);
    assert.equal(s1.status, 'active');
    assert.equal(s1.lastActivityAt, base);
    assert.equal(s1.idleRemainingMs, IDLE_LOCK_MS - 10_000);

    // Touching activity updates last_activity_at
    await touchSessionActivity(db, created.tokenHash, base + 15_000);
    const s2 = await getSessionState(db, created.token, TEST_SECRET, base + 40_000);
    assert.equal(s2.status, 'active');
    assert.equal(s2.lastActivityAt, base + 15_000);

    // Idle >= 30s locks the session automatically
    const sLocked = await getSessionState(db, created.token, TEST_SECRET, base + 45_000);
    assert.equal(sLocked.status, 'locked');

    // Subsequent check stays locked
    const sStillLocked = await getSessionState(db, created.token, TEST_SECRET, base + 46_000);
    assert.equal(sStillLocked.status, 'locked');

    // Unlock and manual lock
    await unlockSession(db, created.tokenHash, base + 50_000);
    assert.equal((await getSessionState(db, created.token, TEST_SECRET, base + 51_000)).status, 'active');
    await lockSession(db, created.tokenHash);
    assert.equal((await getSessionState(db, created.token, TEST_SECRET, base + 52_000)).status, 'locked');

    // 12-hour expiry deletes session
    const sExpired = await getSessionState(db, created.token, TEST_SECRET, base + SESSION_TTL_MS);
    assert.equal(sExpired.status, 'expired');
    assert.equal((await getSessionState(db, created.token, TEST_SECRET, base + SESSION_TTL_MS)).status, 'missing');

    // Delete & purge helpers
    const second = await createSession(db, 'user2', TEST_SECRET, base);
    const third = await createSession(db, 'user1', TEST_SECRET, base);
    await deleteSession(db, second.tokenHash);
    const purged = await purgeExpiredSessions(db, base + SESSION_TTL_MS + 1);
    assert.equal(purged, 1);
    assert.equal((await getSessionState(db, third.token, TEST_SECRET, base)).status, 'missing');
  });
});
