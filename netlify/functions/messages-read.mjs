import { isMethod, jsonResponse, readJsonBody } from './lib/http.mjs';
import { markMessagesRead } from './lib/messages.mjs';
import { requireSession, withRuntime } from './lib/runtime.mjs';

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

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse(400, { error: parsed.error });
      }

      const result = await markMessagesRead(
        db,
        auth.state.userId,
        parsed.data.ids,
        now
      );

      return jsonResponse(200, {
        updated: result.updated,
        readAt: result.readAt,
        deleteAt: result.deleteAt,
        serverTime: now,
      });
    },
    { requireOrigin: true }
  )(request);
}
