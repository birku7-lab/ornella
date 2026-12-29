import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import activityHandler from '../netlify/functions/activity.mjs';
import cleanupHandler, { config as cleanupConfig } from '../netlify/functions/cleanup.mjs';
import lockHandler from '../netlify/functions/lock.mjs';
import loginHandler from '../netlify/functions/login.mjs';
import logoutHandler from '../netlify/functions/logout.mjs';
import messagesReadHandler from '../netlify/functions/messages-read.mjs';
import messagesHandler from '../netlify/functions/messages.mjs';
import sessionHandler from '../netlify/functions/session.mjs';
import unlockHandler from '../netlify/functions/unlock.mjs';
import { setDbForTests } from '../netlify/functions/lib/db.mjs';
import {
  TEST_USER1_PASSWORD,
  TEST_USER2_PASSWORD,
  extractCookiePair,
  makeRequest,
  mountTestEnv,
} from './helpers.mjs';

describe('Netlify Functions end-to-end', () => {
  it('enforces methods, origin checks, missing env (503), and db/handler errors (500)', async () => {
    // 405 Method Not Allowed checks
    assert.equal((await loginHandler(makeRequest('/api/login', { method: 'GET' }))).status, 405);
    assert.equal((await logoutHandler(makeRequest('/api/logout', { method: 'GET' }))).status, 405);
    assert.equal((await sessionHandler(makeRequest('/api/session', { method: 'POST' }))).status, 405);
    assert.equal((await activityHandler(makeRequest('/api/activity', { method: 'GET' }))).status, 405);
    assert.equal((await lockHandler(makeRequest('/api/lock', { method: 'GET' }))).status, 405);
    assert.equal((await unlockHandler(makeRequest('/api/unlock', { method: 'GET' }))).status, 405);
    assert.equal((await messagesHandler(makeRequest('/api/messages', { method: 'DELETE' }))).status, 405);
    assert.equal((await messagesReadHandler(makeRequest('/api/messages/read', { method: 'GET' }))).status, 405);

    // 403 Origin check on state-changing routes
    assert.equal((await loginHandler(makeRequest('/api/login', { method: 'POST', origin: null }))).status, 403);
    assert.equal((await messagesHandler(makeRequest('/api/messages', { method: 'POST', origin: 'https://evil.test' }))).status, 403);

    // 503 when env vars are missing
    const savedKey = process.env.MESSAGE_ENCRYPTION_KEY;
    delete process.env.MESSAGE_ENCRYPTION_KEY;
    try {
      assert.equal((await sessionHandler(makeRequest('/api/session'))).status, 503);
      assert.equal((await cleanupHandler()).status, 503);
    } finally {
      if (savedKey !== undefined) {
        process.env.MESSAGE_ENCRYPTION_KEY = savedKey;
      }
    }

    // 500 when database fails during connect
    const mounted = await mountTestEnv();
    try {
      setDbForTests(
        {
          execute: async () => {
            throw new Error('boom');
          },
        },
        mounted.env.TURSO_DATABASE_URL
      );
      assert.equal((await sessionHandler(makeRequest('/api/session'))).status, 500);
      assert.equal((await cleanupHandler()).status, 500);

      // 500 when handler throws after schema init succeeds
      let calls = 0;
      setDbForTests(
        {
          execute: async () => {
            calls += 1;
            if (calls > 6) {
              throw new Error('query exploded');
            }
            return { rows: [], rowsAffected: 0 };
          },
        },
        mounted.env.TURSO_DATABASE_URL
      );
      assert.equal(
        (
          await sessionHandler(
            makeRequest('/api/session', { cookie: 'ornella_session=abc' })
          )
        ).status,
        500
      );
    } finally {
      mounted.restore();
    }

    assert.equal(cleanupConfig.schedule, '* * * * *');
  });

  it('runs complete login, messaging, 10s read-delete, 30s idle lock, unlock, logout, and cleanup flow', async () => {
    const mounted = await mountTestEnv();
    try {
      // Unauthenticated session & protected endpoints
      const unauthSession = await sessionHandler(makeRequest('/api/session'));
      assert.equal(unauthSession.status, 200);
      assert.equal((await unauthSession.json()).authenticated, false);
      assert.equal((await messagesHandler(makeRequest('/api/messages'))).status, 401);
      assert.equal((await activityHandler(makeRequest('/api/activity', { method: 'POST' }))).status, 401);
      assert.equal((await lockHandler(makeRequest('/api/lock', { method: 'POST' }))).status, 401);
      assert.equal((await unlockHandler(makeRequest('/api/unlock', { method: 'POST' }))).status, 401);
      assert.equal((await messagesReadHandler(makeRequest('/api/messages/read', { method: 'POST' }))).status, 401);

      // Bad login inputs
      assert.equal(
        (await loginHandler(makeRequest('/api/login', { method: 'POST', rawBody: 'nope', contentType: 'text/plain' }))).status,
        400
      );
      assert.equal(
        (await loginHandler(makeRequest('/api/login', { method: 'POST', body: { password: '' } }))).status,
        400
      );
      assert.equal(
        (await loginHandler(makeRequest('/api/login', { method: 'POST', body: { password: 'wrong' } }))).status,
        401
      );

      // User 1 logs in
      const login1 = await loginHandler(
        makeRequest('/api/login', {
          method: 'POST',
          body: { password: TEST_USER1_PASSWORD },
        })
      );
      assert.equal(login1.status, 200);
      const cookie1 = extractCookiePair(login1);
      assert.equal((await login1.json()).user, 'user1');
      assert.ok(login1.headers.get('set-cookie').includes('SameSite=Strict'));

      // Active session check
      const sess1 = await sessionHandler(makeRequest('/api/session', { cookie: cookie1 }));
      assert.equal((await sess1.json()).authenticated, true);

      // User 1 sends invalid then valid message
      assert.equal(
        (await messagesHandler(makeRequest('/api/messages', { method: 'POST', cookie: cookie1, rawBody: '{', contentType: 'application/json' }))).status,
        400
      );
      assert.equal(
        (await messagesHandler(makeRequest('/api/messages', { method: 'POST', cookie: cookie1, body: { text: '   ' } }))).status,
        400
      );
      const sendRes = await messagesHandler(
        makeRequest('/api/messages', {
          method: 'POST',
          cookie: cookie1,
          body: { text: 'Hi from person 1' },
        })
      );
      assert.equal(sendRes.status, 201);
      const sentMsg = (await sendRes.json()).message;

      // Activity ping works while active
      const actRes = await activityHandler(
        makeRequest('/api/activity', { method: 'POST', cookie: cookie1 })
      );
      assert.equal(actRes.status, 200);

      // User 2 logs in
      const login2 = await loginHandler(
        makeRequest('/api/login', {
          method: 'POST',
          headers: { 'x-nf-client-connection-ip': '198.51.100.2' },
          body: { password: TEST_USER2_PASSWORD },
        })
      );
      assert.equal(login2.status, 200);
      const cookie2 = extractCookiePair(login2);
      assert.equal((await login2.json()).user, 'user2');

      // User 2 polls messages -> marks delivered
      const list2 = await messagesHandler(makeRequest('/api/messages', { cookie: cookie2 }));
      assert.equal(list2.status, 200);
      const list2Body = await list2.json();
      assert.equal(list2Body.messages[0].text, 'Hi from person 1');
      assert.equal(list2Body.messages[0].status, 'delivered');

      // User 2 marks message read (invalid JSON first, then valid)
      assert.equal(
        (await messagesReadHandler(makeRequest('/api/messages/read', { method: 'POST', cookie: cookie2, rawBody: 'bad', contentType: 'text/plain' }))).status,
        400
      );
      const read2 = await messagesReadHandler(
        makeRequest('/api/messages/read', {
          method: 'POST',
          cookie: cookie2,
          body: { ids: [sentMsg.id] },
        })
      );
      assert.equal(read2.status, 200);
      assert.equal((await read2.json()).updated, 1);

      // User 1 sees read status + deleteAt
      const list1 = await messagesHandler(makeRequest('/api/messages', { cookie: cookie1 }));
      const list1Body = await list1.json();
      assert.equal(list1Body.messages[0].status, 'read');
      assert.ok(list1Body.messages[0].deleteAt > Date.now());

      // Simulate 31s of inactivity on User 1: polling must NOT extend and must return 423
      await mounted.db.execute({
        sql: 'UPDATE sessions SET last_activity_at = ? WHERE user_id = ?',
        args: [Date.now() - 31_000, 'user1'],
      });
      assert.equal((await messagesHandler(makeRequest('/api/messages', { cookie: cookie1 }))).status, 423);
      assert.equal((await messagesHandler(makeRequest('/api/messages', { method: 'POST', cookie: cookie1, body: { text: 'x' } }))).status, 423);
      assert.equal((await messagesReadHandler(makeRequest('/api/messages/read', { method: 'POST', cookie: cookie1, body: { ids: [] } }))).status, 423);
      const lockedSess = await sessionHandler(makeRequest('/api/session', { cookie: cookie1 }));
      assert.equal((await lockedSess.json()).locked, true);

      // Manual lock on User 2
      assert.equal((await lockHandler(makeRequest('/api/lock', { method: 'POST', cookie: cookie2 }))).status, 200);

      // Unlock validations (bad JSON, empty password, wrong password, success)
      assert.equal(
        (await unlockHandler(makeRequest('/api/unlock', { method: 'POST', cookie: cookie1, rawBody: 'x', contentType: 'text/plain' }))).status,
        400
      );
      assert.equal(
        (await unlockHandler(makeRequest('/api/unlock', { method: 'POST', cookie: cookie1, body: { password: '' } }))).status,
        400
      );
      assert.equal(
        (await unlockHandler(makeRequest('/api/unlock', { method: 'POST', cookie: cookie1, body: { password: TEST_USER2_PASSWORD } }))).status,
        401
      );
      const unlock1 = await unlockHandler(
        makeRequest('/api/unlock', {
          method: 'POST',
          cookie: cookie1,
          body: { password: TEST_USER1_PASSWORD },
        })
      );
      assert.equal(unlock1.status, 200);
      assert.equal((await unlock1.json()).locked, false);

      // Unlock rate limit on User 2 (5 failures -> 429, and subsequent call hits pre-check 429)
      for (let i = 0; i < 4; i += 1) {
        assert.equal(
          (await unlockHandler(makeRequest('/api/unlock', { method: 'POST', cookie: cookie2, headers: { 'x-nf-client-connection-ip': '203.0.113.88' }, body: { password: 'bad' } }))).status,
          401
        );
      }
      assert.equal(
        (await unlockHandler(makeRequest('/api/unlock', { method: 'POST', cookie: cookie2, headers: { 'x-nf-client-connection-ip': '203.0.113.88' }, body: { password: 'bad' } }))).status,
        429
      );
      assert.equal(
        (await unlockHandler(makeRequest('/api/unlock', { method: 'POST', cookie: cookie2, headers: { 'x-nf-client-connection-ip': '203.0.113.88' }, body: { password: TEST_USER2_PASSWORD } }))).status,
        429
      );

      // Login rate limit (5 failures -> 429, and subsequent call hits pre-check 429)
      for (let i = 0; i < 4; i += 1) {
        assert.equal(
          (await loginHandler(makeRequest('/api/login', { method: 'POST', headers: { 'x-nf-client-connection-ip': '203.0.113.99' }, body: { password: 'bad' } }))).status,
          401
        );
      }
      assert.equal(
        (await loginHandler(makeRequest('/api/login', { method: 'POST', headers: { 'x-nf-client-connection-ip': '203.0.113.99' }, body: { password: 'bad' } }))).status,
        429
      );
      assert.equal(
        (await loginHandler(makeRequest('/api/login', { method: 'POST', headers: { 'x-nf-client-connection-ip': '203.0.113.99' }, body: { password: TEST_USER1_PASSWORD } }))).status,
        429
      );

      // Expired session clears cookie on GET /api/session
      await mounted.db.execute({
        sql: 'UPDATE sessions SET expires_at = ? WHERE user_id = ?',
        args: [Date.now() - 1000, 'user2'],
      });
      const expiredSess = await sessionHandler(makeRequest('/api/session', { cookie: cookie2 }));
      assert.equal((await expiredSess.json()).authenticated, false);
      assert.ok(expiredSess.headers.get('set-cookie').includes('Max-Age=0'));

      // Scheduled cleanup purges expired messages/sessions/attempts
      await mounted.db.execute({
        sql: 'UPDATE messages SET delete_at = ? WHERE id = ?',
        args: [Date.now() - 1000, sentMsg.id],
      });
      const cleanupRes = await cleanupHandler();
      assert.equal(cleanupRes.status, 200);
      assert.equal((await cleanupRes.json()).deletedMessages, 1);

      // Logout with cookie and without cookie
      const logout1 = await logoutHandler(
        makeRequest('/api/logout', { method: 'POST', cookie: cookie1 })
      );
      assert.equal(logout1.status, 200);
      assert.ok(logout1.headers.get('set-cookie').includes('Max-Age=0'));
      assert.equal((await logoutHandler(makeRequest('/api/logout', { method: 'POST' }))).status, 200);
    } finally {
      mounted.restore();
    }
  });
});
