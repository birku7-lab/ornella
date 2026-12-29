import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ConfigError,
  SESSION_COOKIE_NAME,
  loadConfig,
} from '../netlify/functions/lib/config.mjs';
import {
  clearSessionCookie,
  createSessionCookie,
  getClientIp,
  getExpectedOrigin,
  getSessionCookie,
  isMethod,
  jsonResponse,
  parseCookies,
  readJsonBody,
  verifyOrigin,
} from '../netlify/functions/lib/http.mjs';
import { makeTestEnv } from './helpers.mjs';

describe('config loader', () => {
  it('loads valid configuration from passed env object', () => {
    const env = makeTestEnv({ TURSO_DATABASE_URL: '  libsql://db.turso.io  ' });
    const config = loadConfig(env);
    assert.equal(config.tursoDatabaseUrl, 'libsql://db.turso.io');
    assert.equal(config.messageEncryptionKey.length, 64);
  });

  it('defaults to process.env when no argument is provided', () => {
    const env = makeTestEnv();
    const saved = {};
    for (const [k, v] of Object.entries(env)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    try {
      const config = loadConfig();
      assert.equal(config.sessionSecret, env.SESSION_SECRET);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
    }
  });

  it('throws ConfigError when required env vars are missing or invalid', () => {
    assert.throws(
      () => loadConfig({}),
      (err) => err instanceof ConfigError && err.message.includes('TURSO_DATABASE_URL')
    );
    assert.throws(
      () => loadConfig(makeTestEnv({ SESSION_SECRET: '   ' })),
      (err) => err instanceof ConfigError && err.message.includes('SESSION_SECRET')
    );
    assert.throws(
      () => loadConfig(makeTestEnv({ MESSAGE_ENCRYPTION_KEY: 'not-hex' })),
      (err) => err instanceof ConfigError && err.message.includes('64 hexadecimal')
    );
  });
});

describe('http helpers', () => {
  it('builds JSON responses with security headers', async () => {
    const res = jsonResponse(201, { ok: true }, { 'X-Custom': '1' });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-custom'), '1');
    assert.deepEqual(await res.json(), { ok: true });
  });

  it('parses and formats session cookies with HttpOnly Secure SameSite=Strict', () => {
    assert.deepEqual(parseCookies(null), {});
    assert.deepEqual(parseCookies('malformed; a=1; b=two=three'), {
      a: '1',
      b: 'two=three',
    });

    const cookie = createSessionCookie('tok123');
    assert.ok(cookie.includes(`${SESSION_COOKIE_NAME}=tok123`));
    assert.ok(cookie.includes('HttpOnly'));
    assert.ok(cookie.includes('Secure'));
    assert.ok(cookie.includes('SameSite=Strict'));
    assert.ok(cookie.includes('Max-Age=43200'));

    const cleared = clearSessionCookie();
    assert.ok(cleared.includes(`${SESSION_COOKIE_NAME}=;`));
    assert.ok(cleared.includes('Max-Age=0'));

    const req = new Request('https://ornella.test/api/session', {
      headers: { cookie: `other=1; ${SESSION_COOKIE_NAME}=abc` },
    });
    assert.equal(getSessionCookie(req), 'abc');
    assert.equal(getSessionCookie(new Request('https://ornella.test/api/session')), null);
  });

  it('verifies Origin against request host and forwarded headers', () => {
    const reqForwarded = new Request('http://internal/api/login', {
      method: 'POST',
      headers: {
        'x-forwarded-host': 'app.netlify.app, proxy',
        'x-forwarded-proto': 'https, http',
        origin: 'https://app.netlify.app',
      },
    });
    assert.equal(getExpectedOrigin(reqForwarded), 'https://app.netlify.app');
    assert.equal(verifyOrigin(reqForwarded), true);

    const reqHost = new Request('https://example.test/api/login', {
      method: 'POST',
      headers: { host: 'example.test', origin: 'https://example.test' },
    });
    assert.equal(verifyOrigin(reqHost), true);

    const reqNoHost = new Request('https://fallback.test/api/login', {
      method: 'POST',
      headers: { origin: 'https://fallback.test' },
    });
    assert.equal(verifyOrigin(reqNoHost), true);

    assert.equal(
      verifyOrigin(new Request('https://example.test/api/login', { method: 'POST' })),
      false
    );
    assert.equal(
      verifyOrigin(
        new Request('https://example.test/api/login', {
          method: 'POST',
          headers: { origin: 'not a url' },
        })
      ),
      false
    );
    assert.equal(
      verifyOrigin(
        new Request('https://example.test/api/login', {
          method: 'POST',
          headers: { origin: 'ftp://example.test' },
        })
      ),
      false
    );
    assert.equal(
      verifyOrigin(
        new Request('https://example.test/api/login', {
          method: 'POST',
          headers: { origin: 'https://evil.test' },
        })
      ),
      false
    );
  });

  it('extracts client IP safely', () => {
    assert.equal(
      getClientIp(
        new Request('https://a.test', {
          headers: { 'x-nf-client-connection-ip': ' 203.0.113.10 ' },
        })
      ),
      '203.0.113.10'
    );
    assert.equal(
      getClientIp(
        new Request('https://a.test', {
          headers: { 'x-forwarded-for': '198.51.100.7, 10.0.0.1' },
        })
      ),
      '198.51.100.7'
    );
    assert.equal(getClientIp(new Request('https://a.test')), 'unknown');
  });

  it('validates JSON request bodies and HTTP methods', async () => {
    assert.equal(
      isMethod(new Request('https://a.test', { method: 'post' }), 'POST'),
      true
    );
    assert.equal(isMethod(new Request('https://a.test'), 'POST'), false);

    assert.equal(
      (await readJsonBody(new Request('https://a.test', { method: 'POST' }))).ok,
      false
    );
    assert.equal(
      (
        await readJsonBody(
          new Request('https://a.test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{bad json',
          })
        )
      ).ok,
      false
    );
    assert.equal(
      (
        await readJsonBody(
          new Request('https://a.test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '[]',
          })
        )
      ).ok,
      false
    );
    assert.deepEqual(
      await readJsonBody(
        new Request('https://a.test', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ hello: 'world' }),
        })
      ),
      { ok: true, data: { hello: 'world' } }
    );
  });
});
