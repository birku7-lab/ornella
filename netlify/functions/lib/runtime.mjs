import { ConfigError, loadConfig } from './config.mjs';
import { getDb } from './db.mjs';
import {
  clearSessionCookie,
  getSessionCookie,
  jsonResponse,
  verifyOrigin,
} from './http.mjs';
import { getSessionState } from './sessions.mjs';

export function withRuntime(handler, { requireOrigin = false } = {}) {
  return async (request) => {
    if (requireOrigin && !verifyOrigin(request)) {
      return jsonResponse(403, { error: 'Invalid request origin' });
    }

    let config;
    let db;
    try {
      config = loadConfig(process.env);
      db = await getDb(config);
    } catch (error) {
      if (error instanceof ConfigError) {
        return jsonResponse(503, {
          error: 'Server configuration is incomplete',
          configured: false,
        });
      }
      return jsonResponse(500, { error: 'Database connection error' });
    }

    try {
      return await handler({ request, config, db, now: Date.now() });
    } catch {
      return jsonResponse(500, { error: 'Internal server error' });
    }
  };
}

export async function requireSession(db, request, secret, now, { allowLocked = false } = {}) {
  const token = getSessionCookie(request);
  const state = await getSessionState(db, token, secret, now);

  if (state.status === 'missing' || state.status === 'expired') {
    return {
      ok: false,
      response: jsonResponse(
        401,
        { error: 'Authentication required', authenticated: false },
        { 'Set-Cookie': clearSessionCookie() }
      ),
    };
  }

  if (state.status === 'locked' && !allowLocked) {
    return {
      ok: false,
      response: jsonResponse(423, {
        error: 'Session locked due to inactivity',
        authenticated: true,
        locked: true,
        user: state.userId,
        serverTime: now,
      }),
    };
  }

  return { ok: true, state };
}
