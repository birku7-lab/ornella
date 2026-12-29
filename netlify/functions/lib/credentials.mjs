import { hashPassword } from './crypto.mjs';

export async function getEffectivePasswordHashes(db, config) {
  const hashes = {
    user1: config.user1PasswordHash,
    user2: config.user2PasswordHash,
  };

  const result = await db.execute(
    'SELECT user_id, password_hash FROM user_credentials'
  );

  for (const row of result.rows) {
    const userId = String(row.user_id);
    if (userId === 'user1' || userId === 'user2') {
      hashes[userId] = String(row.password_hash);
    }
  }

  return hashes;
}

export async function savePasswordHash(db, userId, newPassword, now = Date.now()) {
  const passwordHash = hashPassword(newPassword);
  await db.execute({
    sql: `INSERT INTO user_credentials (user_id, password_hash, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            password_hash = excluded.password_hash,
            updated_at = excluded.updated_at`,
    args: [userId, passwordHash, now],
  });
  return passwordHash;
}
