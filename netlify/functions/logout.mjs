import {
  clearSessionCookie,
  getSessionCookie,
  isMethod,
  jsonResponse,
} from './lib/http.mjs';
import { withRuntime } from './lib/runtime.mjs';
import { deleteSession, hashSessionToken } from './lib/sessions.mjs';

export default async function handler(request) {
  if (!isMethod(request, 'POST')) {
    return jsonResponse(405, { error: 'Method not allowed' }, { Allow: 'POST' });
  }

  return withRuntime(
    async ({ config, db }) => {
      const token = getSessionCookie(request);
      if (token) {
        const tokenHash = hashSessionToken(token, config.sessionSecret);
        await deleteSession(db, tokenHash);
      }

      return jsonResponse(
        200,
        { authenticated: false },
        { 'Set-Cookie': clearSessionCookie() }
      );
    },
    { requireOrigin: true }
  )(request);
}
