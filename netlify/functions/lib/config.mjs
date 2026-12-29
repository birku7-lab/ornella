export const SESSION_COOKIE_NAME = 'ornella_session';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;
export const IDLE_LOCK_MS = 30 * 1000;
export const MESSAGE_DELETE_AFTER_READ_MS = 10 * 1000;
export const MAX_MESSAGE_LENGTH = 2000;
export const MIN_PASSWORD_LENGTH = 4;
export const MAX_PASSWORD_LENGTH = 256;
export const MAX_READ_BATCH = 100;
export const RATE_LIMIT_MAX_ATTEMPTS = 5;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_LOCKOUT_MS = 15 * 60 * 1000;

const REQUIRED_VARS = [
  'TURSO_DATABASE_URL',
  'TURSO_AUTH_TOKEN',
  'USER1_PASSWORD_HASH',
  'USER2_PASSWORD_HASH',
  'SESSION_SECRET',
  'MESSAGE_ENCRYPTION_KEY',
];

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function loadConfig(env = process.env) {
  const missing = REQUIRED_VARS.filter((key) => {
    const val = env[key];
    return typeof val !== 'string' || val.trim().length === 0;
  });

  if (missing.length > 0) {
    throw new ConfigError(
      `Missing required environment variables: ${missing.join(', ')}`
    );
  }

  const encryptionKey = env.MESSAGE_ENCRYPTION_KEY.trim();
  if (!HEX_64_RE.test(encryptionKey)) {
    throw new ConfigError(
      'MESSAGE_ENCRYPTION_KEY must be exactly 64 hexadecimal characters'
    );
  }

  return {
    tursoDatabaseUrl: env.TURSO_DATABASE_URL.trim(),
    tursoAuthToken: env.TURSO_AUTH_TOKEN.trim(),
    user1PasswordHash: env.USER1_PASSWORD_HASH.trim(),
    user2PasswordHash: env.USER2_PASSWORD_HASH.trim(),
    sessionSecret: env.SESSION_SECRET.trim(),
    messageEncryptionKey: encryptionKey,
  };
}
