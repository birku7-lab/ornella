import { IDLE_LOCK_MS } from './lib/config.mjs';
import { isMethod, jsonResponse } from './lib/http.mjs';
import { requireSession, withRuntime } from './lib/runtime.mjs';
import { touchSessionActivity } from './lib/sessions.mjs';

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

      await touchSessionActivity(db, auth.state.tokenHash, now);
      return jsonResponse(200, {
        ok: true,
        idleLockMs: IDLE_LOCK_MS,
        idleRemainingMs: IDLE_LOCK_MS,
        serverTime: now,
      });
    },
    { requireOrigin: true }
  )(request);
}
