import { IDLE_LOCK_MS } from './lib/config.mjs';
import { clearSessionCookie, getSessionCookie, isMethod, jsonResponse } from './lib/http.mjs';
import { withRuntime } from './lib/runtime.mjs';
import { getSessionState } from './lib/sessions.mjs';

export default async function handler(request) {
  if (!isMethod(request, 'GET')) {
    return jsonResponse(405, { error: 'Method not allowed' }, { Allow: 'GET' });
  }

  return withRuntime(async ({ config, db, now }) => {
    const token = getSessionCookie(request);
    const state = await getSessionState(db, token, config.sessionSecret, now);

    if (state.status === 'missing' || state.status === 'expired') {
      const headers =
        state.status === 'expired'
          ? { 'Set-Cookie': clearSessionCookie() }
          : {};
      return jsonResponse(
        200,
        {
          authenticated: false,
          locked: false,
          configured: true,
          idleLockMs: IDLE_LOCK_MS,
          serverTime: now,
        },
        headers
      );
    }

    if (state.status === 'locked') {
      return jsonResponse(200, {
        authenticated: true,
        locked: true,
        configured: true,
        user: state.userId,
        expiresAt: state.expiresAt,
        idleLockMs: IDLE_LOCK_MS,
        serverTime: now,
      });
    }

    return jsonResponse(200, {
      authenticated: true,
      locked: false,
      configured: true,
      user: state.userId,
      expiresAt: state.expiresAt,
      idleLockMs: IDLE_LOCK_MS,
      idleRemainingMs: state.idleRemainingMs,
      serverTime: now,
    });
  })(request);
}
