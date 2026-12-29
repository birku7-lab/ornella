import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

const HEX_128_RE = /^[0-9a-fA-F]{128}$/;

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const hex = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hex}`;
}

export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }

  const sep = storedHash.lastIndexOf(':');
  if (sep <= 0) {
    return false;
  }

  const salt = storedHash.slice(0, sep);
  const expectedHex = storedHash.slice(sep + 1);
  if (!HEX_128_RE.test(expectedHex)) {
    return false;
  }

  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return timingSafeEqual(derived, expected);
}

export function identifyUser(password, user1Hash, user2Hash) {
  const matchesUser1 = verifyPassword(password, user1Hash);
  const matchesUser2 = verifyPassword(password, user2Hash);

  if (matchesUser1 && matchesUser2) {
    return null;
  }
  if (matchesUser1) {
    return 'user1';
  }
  if (matchesUser2) {
    return 'user2';
  }
  return null;
}

export function generateSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function hashWithSecret(value, secret) {
  return createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

function buildAad(id, sender, recipient) {
  return Buffer.from(`${id}:${sender}:${recipient}`, 'utf8');
}

export function encryptMessage(plaintext, keyHex, { id, sender, recipient }) {
  const key = Buffer.from(keyHex, 'hex');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(buildAad(id, sender, recipient));

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

export function decryptMessage(
  { ciphertext, iv, authTag },
  keyHex,
  { id, sender, recipient }
) {
  const key = Buffer.from(keyHex, 'hex');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(iv, 'base64')
  );
  decipher.setAAD(buildAad(id, sender, recipient));
  decipher.setAuthTag(Buffer.from(authTag, 'base64'));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}
