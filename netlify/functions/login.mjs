import { IDLE_LOCK_MS, MAX_PASSWORD_LENGTH } from './lib/config.mjs';
import { getEffectivePasswordHashes } from './lib/credentials.mjs';
import { identifyUser } from './lib/crypto.mjs';
import {
  createSessionCookie,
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
import { withRuntime } from './lib/runtime.mjs';
import { createSession } from './lib/sessions.mjs';

export default async function handler(request) {
  if (!isMethod(request, 'POST')) {
    return jsonResponse(405, { error: 'Method not allowed' }, { Allow: 'POST' });
  }

  return withRuntime(
    async ({ config, db, now }) => {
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
      const userId = identifyUser(password, hashes.user1, hashes.user2);

      if (!userId) {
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
      const session = await createSession(db, userId, config.sessionSecret, now);

      return jsonResponse(
        200,
        {
          authenticated: true,
          locked: false,
          user: session.userId,
          expiresAt: session.expiresAt,
          idleLockMs: IDLE_LOCK_MS,
          serverTime: now,
        },
        { 'Set-Cookie': createSessionCookie(session.token) }
      );
    },
    { requireOrigin: true }
  )(request);
}
