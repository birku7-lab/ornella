import { createClient } from '@libsql/client';
import { hashPassword } from '../netlify/functions/lib/crypto.mjs';
import { ensureSchema, setDbForTests } from '../netlify/functions/lib/db.mjs';

export const TEST_ORIGIN = 'https://ornella.test';
export const TEST_USER1_PASSWORD = 'correct-horse-user-one';
export const TEST_USER2_PASSWORD = 'correct-horse-user-two';
export const TEST_KEY_HEX =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
export const TEST_SECRET = 'test-session-secret-value';

export const TEST_USER1_HASH = hashPassword(TEST_USER1_PASSWORD, 'literal-salt-1');
export const TEST_USER2_HASH = hashPassword(TEST_USER2_PASSWORD, 'literal-salt-2');

export function makeTestEnv(overrides = {}) {
  return {
    TURSO_DATABASE_URL: 'file::memory:',
    TURSO_AUTH_TOKEN: 'test-token',
    USER1_PASSWORD_HASH: TEST_USER1_HASH,
    USER2_PASSWORD_HASH: TEST_USER2_HASH,
    SESSION_SECRET: TEST_SECRET,
    MESSAGE_ENCRYPTION_KEY: TEST_KEY_HEX,
    ...overrides,
  };
}

export async function createTestDb() {
  const db = createClient({ url: ':memory:' });
  await ensureSchema(db);
  return db;
}

export async function mountTestEnv(overrides = {}) {
  const env = makeTestEnv(overrides);
  const db = await createTestDb();
  const saved = {};
  for (const key of Object.keys(env)) {
    saved[key] = process.env[key];
    process.env[key] = env[key];
  }
  setDbForTests(db, env.TURSO_DATABASE_URL);
  return {
    db,
    env,
    restore() {
      for (const key of Object.keys(env)) {
        if (saved[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = saved[key];
        }
      }
      setDbForTests(null, null);
    },
  };
}

export function makeRequest(path, { method = 'GET', origin = TEST_ORIGIN, cookie, body, headers = {}, rawBody, contentType = 'application/json' } = {}) {
  const reqHeaders = new Headers(headers);
  if (origin !== null && method !== 'GET' && !reqHeaders.has('origin')) {
    reqHeaders.set('origin', origin);
  }
  if (cookie) {
    reqHeaders.set('cookie', cookie);
  }
  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
    if (contentType !== null && !reqHeaders.has('content-type')) {
      reqHeaders.set('content-type', contentType);
    }
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    if (!reqHeaders.has('content-type')) {
      reqHeaders.set('content-type', 'application/json');
    }
  }
  return new Request(`${TEST_ORIGIN}${path}`, {
    method,
    headers: reqHeaders,
    body: payload,
  });
}

export function extractCookiePair(response) {
  const setCookie = response.headers.get('set-cookie');
  if (!setCookie) {
    return '';
  }
  return setCookie.split(';')[0];
}
