import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  decryptMessage,
  encryptMessage,
  generateSessionToken,
  hashPassword,
  hashWithSecret,
  identifyUser,
  verifyPassword,
} from '../netlify/functions/lib/crypto.mjs';
import { TEST_KEY_HEX } from './helpers.mjs';

describe('crypto helpers', () => {
  it('hashes passwords in salt:hex format using literal salt string', () => {
    const hash = hashPassword('hunter2', 'my-literal-salt');
    const expectedHex = scryptSync('hunter2', 'my-literal-salt', 64).toString('hex');
    assert.equal(hash, `my-literal-salt:${expectedHex}`);
    assert.equal(verifyPassword('hunter2', hash), true);
    assert.equal(verifyPassword('wrong-password', hash), false);
  });

  it('generates a random salt when none is provided', () => {
    const hashA = hashPassword('same-password');
    const hashB = hashPassword('same-password');
    assert.notEqual(hashA, hashB);
    assert.equal(verifyPassword('same-password', hashA), true);
    assert.equal(verifyPassword('same-password', hashB), true);
  });

  it('rejects malformed password inputs and hashes', () => {
    assert.equal(verifyPassword(123, 'salt:00'), false);
    assert.equal(verifyPassword('pw', null), false);
    assert.equal(verifyPassword('pw', 'nocolon'), false);
    assert.equal(verifyPassword('pw', `:${'a'.repeat(128)}`), false);
    assert.equal(verifyPassword('pw', 'salt:short'), false);
    assert.equal(verifyPassword('pw', `salt:${'z'.repeat(128)}`), false);
  });

  it('identifies user1, user2, neither, or rejects duplicate identical hashes', () => {
    const h1 = hashPassword('pass-one', 'salt-1');
    const h2 = hashPassword('pass-two', 'salt-2');
    const hDup = hashPassword('pass-one', 'salt-dup');

    assert.equal(identifyUser('pass-one', h1, h2), 'user1');
    assert.equal(identifyUser('pass-two', h1, h2), 'user2');
    assert.equal(identifyUser('nope', h1, h2), null);
    assert.equal(identifyUser('pass-one', h1, hDup), null);
  });

  it('generates unique URL-safe session tokens and deterministic HMAC hashes', () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();
    assert.notEqual(t1, t2);
    assert.ok(t1.length >= 40);

    const h1 = hashWithSecret('value', 'secret');
    const h2 = hashWithSecret('value', 'secret');
    const h3 = hashWithSecret('value', 'other-secret');
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
    assert.equal(h1.length, 64);
  });

  it('encrypts and decrypts messages with AES-256-GCM and enforces AAD integrity', () => {
    const meta = { id: 'msg-1', sender: 'user1', recipient: 'user2' };
    const encrypted = encryptMessage('Hello Ornella!', TEST_KEY_HEX, meta);

    assert.notEqual(encrypted.ciphertext, 'Hello Ornella!');
    assert.equal(decryptMessage(encrypted, TEST_KEY_HEX, meta), 'Hello Ornella!');

    assert.throws(() => {
      decryptMessage(encrypted, TEST_KEY_HEX, {
        ...meta,
        recipient: 'user1',
      });
    });

    assert.throws(() => {
      decryptMessage(
        {
          ...encrypted,
          authTag: Buffer.alloc(16, 1).toString('base64'),
        },
        TEST_KEY_HEX,
        meta
      );
    });
  });
});
