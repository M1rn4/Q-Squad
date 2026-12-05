import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { keccak256 } from 'viem';

const derive = promisify(scrypt);
const bytes = value => Buffer.from(value, 'hex');
const whole = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
const seal = (key, ciphertext) => keccak256(Buffer.concat([key.subarray(16, 32), ciphertext])).slice(2);

function deriveKey(secret, { dklen, n, r, p, salt }) {
  if (dklen !== 32 || !whole(n, 262144) || n < 2 || (n & (n - 1)) || !whole(r, 8) || !whole(p, 8) || typeof salt !== 'string') throw new Error('wallet_keystore_unsupported');
  return derive(Buffer.from(secret, 'utf8'), bytes(salt), dklen, { N: n, r, p, maxmem: 256 * n * r })
    .catch(() => { throw new Error('wallet_keystore_unsupported'); });
}

export async function encryptKey(privateKey, secret, address) {
  const kdfparams = { dklen: 32, n: 131072, r: 8, p: 1, salt: randomBytes(32).toString('hex') };
  const key = await deriveKey(secret, kdfparams);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-128-ctr', key.subarray(0, 16), iv);
  const ciphertext = Buffer.concat([cipher.update(bytes(privateKey.slice(2))), cipher.final()]);
  return { version: 3, id: randomUUID(), address: address.slice(2).toLowerCase(),
    crypto: { cipher: 'aes-128-ctr', cipherparams: { iv: iv.toString('hex') }, ciphertext: ciphertext.toString('hex'),
      kdf: 'scrypt', kdfparams, mac: seal(key, ciphertext) } };
}

export async function decryptKey(keystore, secret) {
  const box = keystore.crypto;
  if (keystore.version !== 3 || box?.kdf !== 'scrypt' || box.cipher !== 'aes-128-ctr' || !box.kdfparams) throw new Error('wallet_keystore_unsupported');
  const key = await deriveKey(secret, box.kdfparams);
  const ciphertext = bytes(box.ciphertext);
  const expected = bytes(box.mac);
  const actual = bytes(seal(key, ciphertext));
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new Error('wallet_unlock_failed');
  const decipher = createDecipheriv('aes-128-ctr', key.subarray(0, 16), bytes(box.cipherparams.iv));
  return `0x${Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('hex')}`;
}
