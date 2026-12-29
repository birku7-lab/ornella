import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getEffectivePasswordHashes,
  savePasswordHash,
} from '../netlify/functions/lib/credentials.mjs';
import { verifyPassword } from '../netlify/functions/lib/crypto.mjs';
import loginHandler from '../netlify/functions/login.mjs';
import passwordHandler from '../netlify/functions/password.mjs';
import sessionHandler from '../netlify/functions/session.mjs';
import unlockHandler from '../netlify/functions/unlock.mjs';
import lockHandler from '../netlify/functions/lock.mjs';
import {
  TEST_USER1_PASSWORD,
  TEST_USER2_PASSWORD,
  createTestDb,
  extractCookiePair,
  makeRequest,
  makeTestEnv,
  mountTestEnv,
} from './helpers.mjs';

describe('credentials helper', () => {
  it('falls back to env hashes, overrides from Turso, and ignores unknown user IDs', async () => {
    const db = await createTestDb();
    const env = makeTestEnv();
    const config = {
      user1PasswordHash: env.USER1_PASSWORD_HASH,
      user2PasswordHash: env.USER2_PASSWORD_HASH,
    };

    const initial = await getEffectivePasswordHashes(db, config);
    assert.equal(verifyPassword(TEST_USER1_PASSWORD, initial.user1), true);
    assert.equal(verifyPassword(TEST_USER2_PASSWORD, initial.user2), true);

    await savePasswordHash(db, 'user1', 'new-pass-one', 1_700_000_000_000);
    await db.execute({
      sql: 'INSERT INTO user_credentials (user_id, password_hash, updated_at) VALUES (?, ?, ?)',
      args: ['unknown', 'ignored:hash', 1_700_000_000_000],
    });

    const updated = await getEffectivePasswordHashes(db, config);
    assert.equal(verifyPassword('new-pass-one', updated.user1), true);
    assert.equal(verifyPassword(TEST_USER1_PASSWORD, updated.user1), false);
    assert.equal(verifyPassword(TEST_USER2_PASSWORD, updated.user2), true);

    // Updating again replaces the existing row cleanly
    await savePasswordHash(db, 'user1', 'brand-new-one', 1_700_000_005_000);
    const updatedAgain = await getEffectivePasswordHashes(db, config);
    assert.equal(verifyPassword('brand-new-one', updatedAgain.user1), true);
  });
});

describe('POST /api/password', () => {
  it('validates method, origin, auth, inputs, uniqueness, rate limit, and updates login/unlock hashes while revoking other sessions', async () => {
    const mounted = await mountTestEnv();
    try {
      // 405 wrong method
      assert.equal(
        (await passwordHandler(makeRequest('/api/password', { method: 'GET' }))).status,
        405
      );
      // 403 missing origin
      assert.equal(
        (await passwordHandler(makeRequest('/api/password', { method: 'POST', origin: null }))).status,
        403
      );
      // 401 unauthenticated
      assert.equal(
        (await passwordHandler(makeRequest('/api/password', { method: 'POST', body: {} }))).status,
        401
      );

      // Log in twice as user1 (simulate two devices)
      const loginA = await loginHandler(
        makeRequest('/api/login', {
          method: 'POST',
          body: { password: TEST_USER1_PASSWORD },
        })
      );
      const cookieA = extractCookiePair(loginA);

      const loginB = await loginHandler(
        makeRequest('/api/login', {
          method: 'POST',
          body: { password: TEST_USER1_PASSWORD },
        })
      );
      const cookieB = extractCookiePair(loginB);

      // Bad JSON / missing / short / identical validation checks
      assert.equal(
        (
          await passwordHandler(
            makeRequest('/api/password', {
              method: 'POST',
              cookie: cookieA,
              rawBody: '{bad',
              contentType: 'application/json',
            })
          )
        ).status,
        400
      );
      assert.equal(
        (
          await passwordHandler(
            makeRequest('/api/password', {
              method: 'POST',
              cookie: cookieA,
              body: { currentPassword: '', newPassword: 'valid-password' },
            })
          )
        ).status,
        400
      );
      assert.equal(
        (
          await passwordHandler(
            makeRequest('/api/password', {
              method: 'POST',
              cookie: cookieA,
              body: { currentPassword: TEST_USER1_PASSWORD, newPassword: '123' },
            })
          )
        ).status,
        400
      );
      assert.equal(
        (
          await passwordHandler(
            makeRequest('/api/password', {
              method: 'POST',
              cookie: cookieA,
              body: {
                currentPassword: TEST_USER1_PASSWORD,
                newPassword: TEST_USER1_PASSWORD,
              },
            })
          )
        ).status,
        400
      );

      // Rejects collision with partner password
      const conflictRes = await passwordHandler(
        makeRequest('/api/password', {
          method: 'POST',
          cookie: cookieA,
          body: {
            currentPassword: TEST_USER1_PASSWORD,
            newPassword: TEST_USER2_PASSWORD,
          },
        })
      );
      assert.equal(conflictRes.status, 409);

      // Rejects incorrect current password
      const wrongCurrent = await passwordHandler(
        makeRequest('/api/password', {
          method: 'POST',
          cookie: cookieA,
          body: {
            currentPassword: 'not-my-password',
            newPassword: 'fresh-password-1',
          },
        })
      );
      assert.equal(wrongCurrent.status, 401);

      // Successfully changes password (including 4-char password)
      const okChange = await passwordHandler(
        makeRequest('/api/password', {
          method: 'POST',
          cookie: cookieA,
          body: {
            currentPassword: TEST_USER1_PASSWORD,
            newPassword: '2029',
          },
        })
      );
      assert.equal(okChange.status, 200);
      assert.equal((await okChange.json()).ok, true);

      // Other session for user1 is revoked
      const sessB = await sessionHandler(makeRequest('/api/session', { cookie: cookieB }));
      assert.equal((await sessB.json()).authenticated, false);

      // Old password no longer logs in; new password logs in as user1
      assert.equal(
        (
          await loginHandler(
            makeRequest('/api/login', {
              method: 'POST',
              body: { password: TEST_USER1_PASSWORD },
            })
          )
        ).status,
        401
      );
      const loginNew = await loginHandler(
        makeRequest('/api/login', {
          method: 'POST',
          body: { password: '2029' },
        })
      );
      assert.equal(loginNew.status, 200);
      assert.equal((await loginNew.json()).user, 'user1');

      // Unlock also uses the new password hash
      await lockHandler(makeRequest('/api/lock', { method: 'POST', cookie: cookieA }));
      assert.equal(
        (
          await unlockHandler(
            makeRequest('/api/unlock', {
              method: 'POST',
              cookie: cookieA,
              body: { password: TEST_USER1_PASSWORD },
            })
          )
        ).status,
        401
      );
      assert.equal(
        (
          await unlockHandler(
            makeRequest('/api/unlock', {
              method: 'POST',
              cookie: cookieA,
              body: { password: '2029' },
            })
          )
        ).status,
        200
      );

      // Rate-limits repeated wrong currentPassword attempts on /api/password
      for (let i = 0; i < 4; i += 1) {
        assert.equal(
          (
            await passwordHandler(
              makeRequest('/api/password', {
                method: 'POST',
                cookie: cookieA,
                headers: { 'x-nf-client-connection-ip': '198.51.100.77' },
                body: { currentPassword: 'wrong', newPassword: '2030' },
              })
            )
          ).status,
          401
        );
      }
      assert.equal(
        (
          await passwordHandler(
            makeRequest('/api/password', {
              method: 'POST',
              cookie: cookieA,
              headers: { 'x-nf-client-connection-ip': '198.51.100.77' },
              body: { currentPassword: 'wrong', newPassword: '2030' },
            })
          )
        ).status,
        429
      );
      assert.equal(
        (
          await passwordHandler(
            makeRequest('/api/password', {
              method: 'POST',
              cookie: cookieA,
              headers: { 'x-nf-client-connection-ip': '198.51.100.77' },
              body: { currentPassword: '2029', newPassword: '2030' },
            })
          )
        ).status,
        429
      );
    } finally {
      mounted.restore();
    }
  });
});
