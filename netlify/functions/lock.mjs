import { isMethod, jsonResponse } from './lib/http.mjs';
import { requireSession, withRuntime } from './lib/runtime.mjs';
import { lockSession } from './lib/sessions.mjs';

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

      await lockSession(db, auth.state.tokenHash);
      return jsonResponse(200, {
        locked: true,
        user: auth.state.userId,
        serverTime: now,
      });
    },
    { requireOrigin: true }
  )(request);
}
