import { randomUUID } from 'node:crypto';
import {
  MAX_MESSAGE_LENGTH,
  MAX_READ_BATCH,
  MESSAGE_DELETE_AFTER_READ_MS,
} from './config.mjs';
import { decryptMessage, encryptMessage } from './crypto.mjs';

export function getPartner(userId) {
  return userId === 'user1' ? 'user2' : 'user1';
}

export function validateMessageText(text) {
  if (typeof text !== 'string') {
    return { ok: false, error: 'Message text must be a string' };
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Message cannot be empty' };
  }
  if (trimmed.length > MAX_MESSAGE_LENGTH) {
    return {
      ok: false,
      error: `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters`,
    };
  }
  return { ok: true, text: trimmed };
}

export async function purgeExpiredMessages(db, now = Date.now()) {
  const result = await db.execute({
    sql: 'DELETE FROM messages WHERE delete_at IS NOT NULL AND delete_at <= ?',
    args: [now],
  });
  return result.rowsAffected;
}

export async function sendMessage(db, sender, text, keyHex, now = Date.now()) {
  const id = randomUUID();
  const recipient = getPartner(sender);
  const encrypted = encryptMessage(text, keyHex, { id, sender, recipient });

  await db.execute({
    sql: `INSERT INTO messages (id, sender, recipient, ciphertext, iv, auth_tag, created_at, delivered_at, read_at, delete_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
    args: [
      id,
      sender,
      recipient,
      encrypted.ciphertext,
      encrypted.iv,
      encrypted.authTag,
      now,
    ],
  });

  return {
    id,
    sender,
    recipient,
    text,
    createdAt: now,
    deliveredAt: null,
    readAt: null,
    deleteAt: null,
    status: 'sent',
  };
}

function resolveMessageStatus(deliveredAt, readAt) {
  if (readAt !== null) {
    return 'read';
  }
  if (deliveredAt !== null) {
    return 'delivered';
  }
  return 'sent';
}

export async function listMessages(db, userId, keyHex, now = Date.now()) {
  await purgeExpiredMessages(db, now);

  await db.execute({
    sql: `UPDATE messages
          SET delivered_at = ?
          WHERE recipient = ? AND delivered_at IS NULL`,
    args: [now, userId],
  });

  const result = await db.execute({
    sql: `SELECT id, sender, recipient, ciphertext, iv, auth_tag, created_at, delivered_at, read_at, delete_at
          FROM messages
          WHERE sender = ? OR recipient = ?
          ORDER BY created_at ASC, rowid ASC`,
    args: [userId, userId],
  });

  return result.rows.map((row) => {
    const id = String(row.id);
    const sender = String(row.sender);
    const recipient = String(row.recipient);
    const deliveredAt = row.delivered_at === null ? null : Number(row.delivered_at);
    const readAt = row.read_at === null ? null : Number(row.read_at);
    const deleteAt = row.delete_at === null ? null : Number(row.delete_at);

    const text = decryptMessage(
      {
        ciphertext: String(row.ciphertext),
        iv: String(row.iv),
        authTag: String(row.auth_tag),
      },
      keyHex,
      { id, sender, recipient }
    );

    return {
      id,
      sender,
      recipient,
      text,
      createdAt: Number(row.created_at),
      deliveredAt,
      readAt,
      deleteAt,
      status: resolveMessageStatus(deliveredAt, readAt),
    };
  });
}

export function sanitizeReadIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0) {
    return [];
  }
  const unique = [];
  const seen = new Set();
  for (const item of ids) {
    if (typeof item !== 'string' || item.length === 0 || item.length > 64) {
      continue;
    }
    if (seen.has(item)) {
      continue;
    }
    seen.add(item);
    unique.push(item);
    if (unique.length >= MAX_READ_BATCH) {
      break;
    }
  }
  return unique;
}

export async function markMessagesRead(db, userId, ids, now = Date.now()) {
  await purgeExpiredMessages(db, now);

  const validIds = sanitizeReadIds(ids);
  if (validIds.length === 0) {
    return { updated: 0, readAt: now, deleteAt: now + MESSAGE_DELETE_AFTER_READ_MS };
  }

  const deleteAt = now + MESSAGE_DELETE_AFTER_READ_MS;
  const placeholders = validIds.map(() => '?').join(', ');

  const result = await db.execute({
    sql: `UPDATE messages
          SET delivered_at = COALESCE(delivered_at, ?),
              read_at = ?,
              delete_at = ?
          WHERE recipient = ?
            AND read_at IS NULL
            AND id IN (${placeholders})`,
    args: [now, now, deleteAt, userId, ...validIds],
  });

  return { updated: result.rowsAffected, readAt: now, deleteAt };
}
