import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_MESSAGE_LENGTH,
  MAX_READ_BATCH,
  MESSAGE_DELETE_AFTER_READ_MS,
} from '../netlify/functions/lib/config.mjs';
import {
  getPartner,
  listMessages,
  markMessagesRead,
  purgeExpiredMessages,
  sanitizeReadIds,
  sendMessage,
  validateMessageText,
} from '../netlify/functions/lib/messages.mjs';
import { TEST_KEY_HEX, createTestDb } from './helpers.mjs';

describe('messages module', () => {
  it('resolves partners and validates message text', () => {
    assert.equal(getPartner('user1'), 'user2');
    assert.equal(getPartner('user2'), 'user1');

    assert.equal(validateMessageText(42).ok, false);
    assert.equal(validateMessageText('   ').ok, false);
    assert.equal(validateMessageText('a'.repeat(MAX_MESSAGE_LENGTH + 1)).ok, false);
    assert.deepEqual(validateMessageText('  hi there  '), {
      ok: true,
      text: 'hi there',
    });
  });

  it('sanitizes read ID batches safely', () => {
    assert.deepEqual(sanitizeReadIds('bad'), []);
    assert.deepEqual(sanitizeReadIds([]), []);
    assert.deepEqual(
      sanitizeReadIds(['id-1', '', 123, 'x'.repeat(65), 'id-1', 'id-2']),
      ['id-1', 'id-2']
    );

    const many = Array.from({ length: MAX_READ_BATCH + 20 }, (_, i) => `m-${i}`);
    assert.equal(sanitizeReadIds(many).length, MAX_READ_BATCH);
  });

  it('encrypts messages at rest, tracks delivered/read, starts 10s countdown, and purges expired', async () => {
    const db = await createTestDb();
    const t0 = 1_700_000_000_000;

    const sent = await sendMessage(db, 'user1', 'Secret note', TEST_KEY_HEX, t0);
    assert.equal(sent.status, 'sent');
    assert.equal(sent.recipient, 'user2');

    // Confirm raw DB does not store plaintext
    const raw = await db.execute({
      sql: 'SELECT ciphertext FROM messages WHERE id = ?',
      args: [sent.id],
    });
    assert.notEqual(String(raw.rows[0].ciphertext), 'Secret note');

    // Sender listing stays "sent"
    const senderList = await listMessages(db, 'user1', TEST_KEY_HEX, t0 + 1000);
    assert.equal(senderList[0].status, 'sent');

    // Recipient listing marks message "delivered"
    const recipientList = await listMessages(db, 'user2', TEST_KEY_HEX, t0 + 2000);
    assert.equal(recipientList[0].status, 'delivered');
    assert.equal(recipientList[0].text, 'Secret note');

    // Empty read batch returns updated: 0
    const emptyRead = await markMessagesRead(db, 'user2', [], t0 + 3000);
    assert.equal(emptyRead.updated, 0);

    // Sender cannot mark own outgoing message as read
    const senderRead = await markMessagesRead(db, 'user1', [sent.id], t0 + 3000);
    assert.equal(senderRead.updated, 0);

    // Recipient views message -> sets read_at and delete_at = +10s
    const readRes = await markMessagesRead(db, 'user2', [sent.id], t0 + 3000);
    assert.equal(readRes.updated, 1);
    assert.equal(readRes.deleteAt, t0 + 3000 + MESSAGE_DELETE_AFTER_READ_MS);

    // Both users see read + deleteAt during the 10-second countdown
    const afterRead = await listMessages(db, 'user1', TEST_KEY_HEX, t0 + 8000);
    assert.equal(afterRead.length, 1);
    assert.equal(afterRead[0].status, 'read');
    assert.equal(afterRead[0].deleteAt, readRes.deleteAt);

    // After 10 seconds, message is permanently deleted
    const afterExpiry = await listMessages(db, 'user2', TEST_KEY_HEX, t0 + 13_000);
    assert.equal(afterExpiry.length, 0);

    // Explicit purge returns count
    const msg2 = await sendMessage(db, 'user2', 'Bye', TEST_KEY_HEX, t0 + 20_000);
    await markMessagesRead(db, 'user1', [msg2.id], t0 + 21_000);
    assert.equal(await purgeExpiredMessages(db, t0 + 31_000), 1);
  });
});
