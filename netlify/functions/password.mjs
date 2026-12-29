import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from './lib/config.mjs';
import {
  getEffectivePasswordHashes,
  savePasswordHash,
} from './lib/credentials.mjs';
import { verifyPassword } from './lib/crypto.mjs';
import {
  getClientIp,
  isMethod,
  jsonResponse,
  readJsonBody,
} from './lib/http.mjs';
import { getPartner } from './lib/messages.mjs';
import {
  checkRateLimit,
  clearRateLimit,
  recordFailedAttempt,
} from './lib/rate-limit.mjs';
import { requireSession, withRuntime } from './lib/runtime.mjs';
import {
  deleteOtherSessionsForUser,
  touchSessionActivity,
} from './lib/sessions.mjs';

export default async function handler(request) {
  if (!isMethod(request, 'POST')) {
    return jsonResponse(405, { error: 'Method not allowed' }, { Allow: 'POST' });
  }

  return withRuntime(
    async ({ config, db, now }) => {
      const auth = await requireSession(db, request, config.sessionSecret, now);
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

      const { currentPassword, newPassword } = parsed.data;
      if (
        typeof currentPassword !== 'string' ||
        currentPassword.length === 0 ||
        currentPassword.length > MAX_PASSWORD_LENGTH
      ) {
        return jsonResponse(400, { error: 'Current password is required' });
      }

      if (
        typeof newPassword !== 'string' ||
        newPassword.length < MIN_PASSWORD_LENGTH ||
        newPassword.length > MAX_PASSWORD_LENGTH
      ) {
        return jsonResponse(400, {
          error: `New password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`,
        });
      }

      if (currentPassword === newPassword) {
        return jsonResponse(400, {
          error: 'New password must be different from your current password',
        });
      }

      const hashes = await getEffectivePasswordHashes(db, config);
      const userId = auth.state.userId;
      const partnerId = getPartner(userId);

      if (!verifyPassword(currentPassword, hashes[userId])) {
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
        return jsonResponse(401, { error: 'Current password is incorrect' });
      }

      if (verifyPassword(newPassword, hashes[partnerId])) {
        return jsonResponse(409, {
          error: 'That password cannot be used. Please choose another.',
        });
      }

      await clearRateLimit(db, ip, config.sessionSecret);
      await savePasswordHash(db, userId, newPassword, now);
      await deleteOtherSessionsForUser(db, userId, auth.state.tokenHash);
      await touchSessionActivity(db, auth.state.tokenHash, now);

      return jsonResponse(200, {
        ok: true,
        serverTime: now,
      });
    },
    { requireOrigin: true }
  )(request);
}
