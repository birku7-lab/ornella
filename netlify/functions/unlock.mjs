import { IDLE_LOCK_MS, MAX_PASSWORD_LENGTH } from './lib/config.mjs';
import { getEffectivePasswordHashes } from './lib/credentials.mjs';
import { verifyPassword } from './lib/crypto.mjs';
import {
  getClientIp,
  isMethod,
  jsonResponse,
  readJsonBody,
} from './lib/http.mjs';
import {
  checkRateLimit,
  clearRateLimit,
  recordFailedAttempt,
} from './lib/rate-limit.mjs';
import { requireSession, withRuntime } from './lib/runtime.mjs';
import { unlockSession } from './lib/sessions.mjs';

export default async function handler(request) {
  if (!isMethod(request, 'POST')) {
    return jsonResponse(405, { error: 'Method not allowed' }, { Allow: 'POST' });
  }

  return withRuntime(
    async ({ config, db, now }) => {
      const auth = await requireSession(db, request, config.sessionSecret, now, {
        allowLocked: true,
      });
      if (!auth.ok) {
        return auth.response;
      }

      const ip = getClientIp(request);
      const limit = await checkRateLimit(db, ip, config.sessionSecret, now);
      if (!limit.allowed) {
        return jsonResponse(
          429,
          {
            error: 'Too many attempts. Please wait before trying again.',
            retryAfterSeconds: limit.retryAfterSeconds,
          },
          { 'Retry-After': String(limit.retryAfterSeconds) }
        );
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse(400, { error: parsed.error });
      }

      const { password } = parsed.data;
      if (
        typeof password !== 'string' ||
        password.length === 0 ||
        password.length > MAX_PASSWORD_LENGTH
      ) {
        return jsonResponse(400, { error: 'Password is required' });
      }

      const hashes = await getEffectivePasswordHashes(db, config);
      const expectedHash = hashes[auth.state.userId];

      if (!verifyPassword(password, expectedHash)) {
        const attempt = await recordFailedAttempt(
          db,
          ip,
          config.sessionSecret,
          now
        );
        if (attempt.lockedUntil !== null) {
          const retryAfterSeconds = Math.ceil((attempt.lockedUntil - now) / 1000);
          return jsonResponse(
            429,
            {
              error: 'Too many attempts. Please wait before trying again.',
              retryAfterSeconds,
            },
            { 'Retry-After': String(retryAfterSeconds) }
          );
        }
        return jsonResponse(401, { error: 'Incorrect password' });
      }

      await clearRateLimit(db, ip, config.sessionSecret);
      await unlockSession(db, auth.state.tokenHash, now);

      return jsonResponse(200, {
        authenticated: true,
        locked: false,
        user: auth.state.userId,
        idleLockMs: IDLE_LOCK_MS,
        serverTime: now,
      });
    },
    { requireOrigin: true }
  )(request);
}
