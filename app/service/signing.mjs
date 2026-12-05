import { generateKeyPairSync, sign, createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalize, fingerprint, pqFingerprint } from '../../shared/verify.mjs';
import { validateReport } from '../../shared/schema.mjs';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';

export function createLocalSigner({ directory, keyMaterial } = {}) {
  let material = keyMaterial;
  if (directory && !material) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try { material = JSON.parse(readFileSync(join(directory, 'service-keys.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const privateKey = material ? createPrivateKey(material.ed25519) : generateKeyPairSync('ed25519').privateKey;
  const pair = { privateKey, publicKey: createPublicKey(privateKey) };
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' });
  const pq = material ? { secretKey: Buffer.from(material.pqSecretKey, 'base64'), publicKey: Buffer.from(material.pqPublicKey, 'base64') } : slh_dsa_sha2_128s.keygen();
  if (directory && !material) writeFileSync(join(directory, 'service-keys.json'), JSON.stringify({
    ed25519: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    pqSecretKey: Buffer.from(pq.secretKey).toString('base64'), pqPublicKey: Buffer.from(pq.publicKey).toString('base64'),
  }), { mode: 0o600, flag: 'wx' });
  const pqPublicKey = Buffer.from(pq.publicKey).toString('base64');
  const pqKeyBinding = sign(null, Buffer.from(`Q-Squad SLH-DSA key v1:${pqPublicKey}`), pair.privateKey).toString('base64');
  return {
    fingerprint: fingerprint(publicKey),
    pqFingerprint: pqFingerprint(pqPublicKey),
    sign(report) {
      validateReport(report);
      return {
        mode: 'local', report, publicKey,
        pqPublicKey, pqKeyBinding,
        signature: { algorithm: 'Ed25519', value: sign(null, Buffer.from(canonicalize(report)), pair.privateKey).toString('base64') },
        pqSignature: { algorithm: 'SLH-DSA-SHA2-128s', value: Buffer.from(slh_dsa_sha2_128s.sign(Buffer.from(canonicalize(report)), pq.secretKey)).toString('base64') },
      };
    },
  };
}
