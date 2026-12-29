import { ConfigError, loadConfig } from './lib/config.mjs';
import { getDb } from './lib/db.mjs';
import { jsonResponse } from './lib/http.mjs';
import { purgeExpiredMessages } from './lib/messages.mjs';
import { purgeStaleAttempts } from './lib/rate-limit.mjs';
import { purgeExpiredSessions } from './lib/sessions.mjs';

export const config = {
  schedule: '* * * * *',
};

export default async function handler() {
  let appConfig;
  let db;
  try {
    appConfig = loadConfig(process.env);
    db = await getDb(appConfig);
  } catch (error) {
    if (error instanceof ConfigError) {
      return jsonResponse(503, { error: 'Server configuration is incomplete' });
    }
    return jsonResponse(500, { error: 'Database connection error' });
  }

  const now = Date.now();
  const deletedMessages = await purgeExpiredMessages(db, now);
  const deletedSessions = await purgeExpiredSessions(db, now);
  const deletedAttempts = await purgeStaleAttempts(db, now);

  return jsonResponse(200, {
    ok: true,
    deletedMessages,
    deletedSessions,
    deletedAttempts,
    cleanedAt: now,
  });
}
