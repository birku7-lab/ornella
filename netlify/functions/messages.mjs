import { isMethod, jsonResponse, readJsonBody, verifyOrigin } from './lib/http.mjs';
import {
  listMessages,
  sendMessage,
  validateMessageText,
} from './lib/messages.mjs';
import { requireSession, withRuntime } from './lib/runtime.mjs';
import { touchSessionActivity } from './lib/sessions.mjs';

export default async function handler(request) {
  if (isMethod(request, 'GET')) {
    return withRuntime(async ({ config, db, now }) => {
      const auth = await requireSession(db, request, config.sessionSecret, now);
      if (!auth.ok) {
        return auth.response;
      }

      const messages = await listMessages(
        db,
        auth.state.userId,
        config.messageEncryptionKey,
        now
      );

      return jsonResponse(200, {
        messages,
        user: auth.state.userId,
        serverTime: now,
      });
    })(request);
  }

  if (isMethod(request, 'POST')) {
    if (!verifyOrigin(request)) {
      return jsonResponse(403, { error: 'Invalid request origin' });
    }

    return withRuntime(async ({ config, db, now }) => {
      const auth = await requireSession(db, request, config.sessionSecret, now);
      if (!auth.ok) {
        return auth.response;
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse(400, { error: parsed.error });
      }

      const validated = validateMessageText(parsed.data.text);
      if (!validated.ok) {
        return jsonResponse(400, { error: validated.error });
      }

      await touchSessionActivity(db, auth.state.tokenHash, now);
      const message = await sendMessage(
        db,
        auth.state.userId,
        validated.text,
        config.messageEncryptionKey,
        now
      );

      return jsonResponse(201, {
        message,
        serverTime: now,
      });
    })(request);
  }

  return jsonResponse(
    405,
    { error: 'Method not allowed' },
    { Allow: 'GET, POST' }
  );
}
