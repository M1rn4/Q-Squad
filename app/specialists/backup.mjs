import { createHash } from 'node:crypto';
import { samples } from './samples.mjs';
import { HttpError } from '../service/auth-secrets.mjs';

const format = 'age-encryption.org/v1';
const fixtures = {
  'backup:legacy': {
    name: 'legacy.age', base64: samples.legacy,
    sha256: 'b9058827cd8673e2219c8efdb7445212dbc9ba58a790b98546ffc4030cf7b6b3',
  },
  'backup:migrated': {
    name: 'migrated.age', base64: samples.migrated,
    sha256: '7427c05600718e4f10250c5f49e3335203b97e4eef6061d878f2d25d73191fa5',
  },
};

export async function scanBackup(resource) {
  const fixture = fixtures[resource];
  if (!fixture) throw new HttpError(403, 'backup_target_not_allowed');
  const bytes = Buffer.from(fixture.base64, 'base64');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== fixture.sha256) throw new HttpError(503, 'backup_fixture_integrity_failed');

  const header = bytes.subarray(0, 4096).toString('latin1');
  const footer = /\n--- [A-Za-z0-9+/]{43}\n/.exec(header);
  if (!header.startsWith(`${format}\n`) || !footer) throw new HttpError(503, 'backup_header_unreadable');
  const stanzaTypes = [...header.slice(0, footer.index).matchAll(/^-> ([!-~]+)(?: |$)/gm)].map(match => match[1]);
  if (!stanzaTypes.length) throw new HttpError(503, 'backup_header_unreadable');

  const wrapping = stanzaTypes.includes('X25519') ? 'classical' :
    stanzaTypes.every(type => type === 'mlkem768x25519') ? 'hybrid' : 'inconclusive';
  const status = { classical: 'fail', hybrid: 'pass', inconclusive: 'not_observed' }[wrapping];
  return {
    evidence: { file: fixture.name, format, sha256, stanzaTypes, wrapping,
      headerBytes: footer.index + footer[0].length },
    check: { status, reason: `backup_key_wrapping_${wrapping}` },
  };
}

export async function compareBackupSamples(resource) {
  const copies = await Promise.all(Object.keys(fixtures).map(async target => {
    const { file, sha256, stanzaTypes, wrapping, headerBytes } = (await scanBackup(target)).evidence;
    return { target, file, sha256, stanzaTypes, wrapping, headerBytes };
  }));
  const own = copies.find(copy => copy.target === resource);
  if (!own) throw new HttpError(403, 'backup_target_not_allowed');
  const other = wrapping => copies.some(copy => copy.target !== resource && copy.wrapping === wrapping);
  const reason = own.wrapping === 'hybrid' && other('classical') ? 'backup_classical_copy_retained' :
    own.wrapping === 'classical' && other('hybrid') ? 'backup_hybrid_copy_available' : 'backup_copies_match';
  return { reason, copies };
}
