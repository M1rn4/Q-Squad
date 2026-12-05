import { createHash, createPublicKey, verify } from 'node:crypto';
import { validateReport } from './schema.mjs';
import { computeLevels } from './checks.mjs';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { canonicalize } from './canonical.mjs';
export { canonicalize } from './canonical.mjs';

export function fingerprint(publicKey) {
  return createHash('sha256').update(createPublicKey(publicKey).export({ type: 'spki', format: 'der' })).digest('hex');
}
export function pqFingerprint(publicKey) {
  return createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex');
}

export function verifyReport(envelope, { trustedFingerprint, trustedPqFingerprint, requiredMode = 'local' } = {}) {
  if (!trustedFingerprint) throw new Error('trusted_fingerprint_required');
  if (requiredMode !== 'local') throw new Error('requested_verification_mode_not_supported');
  if (envelope?.mode !== 'local' || envelope?.signature?.algorithm !== 'Ed25519') throw new Error('unsupported_envelope');
  validateReport(envelope.report);
  if (canonicalize(envelope.report.levels) !== canonicalize(computeLevels(envelope.report.checks, envelope.report.resource.type))) throw new Error('inconsistent_levels');
  if (fingerprint(envelope.publicKey) !== trustedFingerprint) throw new Error('untrusted_signing_key');
  if (!verify(null, Buffer.from(canonicalize(envelope.report)), envelope.publicKey, Buffer.from(envelope.signature.value, 'base64'))) throw new Error('invalid_signature');
  if (envelope.pqSignature?.algorithm !== 'SLH-DSA-SHA2-128s' || !envelope.pqPublicKey) throw new Error('pq_signature_required');
  if (trustedPqFingerprint && pqFingerprint(envelope.pqPublicKey) !== trustedPqFingerprint) throw new Error('untrusted_pq_signing_key');
  const keyBinding = Buffer.from(`Q-Squad SLH-DSA key v1:${envelope.pqPublicKey}`);
  if (!verify(null, keyBinding, envelope.publicKey, Buffer.from(envelope.pqKeyBinding ?? '', 'base64'))) throw new Error('invalid_pq_key_binding');
  if (!slh_dsa_sha2_128s.verify(Buffer.from(envelope.pqSignature.value, 'base64'), Buffer.from(canonicalize(envelope.report)), Buffer.from(envelope.pqPublicKey, 'base64'))) throw new Error('invalid_pq_signature');
  return { valid: true, mode: 'local', postQuantum: true, postQuantumTrust: trustedPqFingerprint ? 'pinned-pq-key' : 'classical-key-binding', reportId: envelope.report.id };
}
