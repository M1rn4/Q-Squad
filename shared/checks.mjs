import { normalizeName } from '../ens/index.mjs';

export const CHECK_IDS = Object.freeze([
  'agent.identity.verified', 'web.tls.v13', 'web.tls.hybrid_kex',
  'web.tls.tls12_fallback', 'web.http.hsts', 'wallet.key.exposed',
  'wallet.account.type', 'contract.admin_keys.exposed',
  'wallet.value_at_risk', 'vault.pq_codehash',
]);

const REPOSITORY_CHECK_IDS = Object.freeze(['repo.build.compiled', 'repo.crypto.ed25519']);
const BACKUP_CHECK_IDS = Object.freeze(['backup.age.key_wrapping']);
const resourceChecks = { repo: REPOSITORY_CHECK_IDS, backup: BACKUP_CHECK_IDS };
export const checkIdsFor = type => Object.hasOwn(resourceChecks, type) ? resourceChecks[type] : CHECK_IDS;
export const BACKUP_DEMO_TARGETS = Object.freeze(['backup:legacy', 'backup:migrated']);
export const REPOSITORY_DEMO_TARGET = 'repo:luxor-demo';
export const GITHUB_DEMO_TARGET = 'https://github.com/pyca/cryptography';
export const WEB_DEMO_TARGET = 'www.google.com';
export const WEB_FULL_TARGETS = Object.freeze([WEB_DEMO_TARGET, 'www.wikipedia.org']);

export function classifyResource(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 2048) throw new Error('invalid_resource');
  const value = input.trim();
  if (/^backup:[a-z0-9][a-z0-9-]{0,62}$/.test(value)) return { type: 'backup', value };
  if (/^repo:[a-z0-9][a-z0-9-]{0,62}$/.test(value)) return { type: 'repo', value };
  if (/^0x[0-9a-fA-F]{40}$/.test(value)) return { type: 'wallet', value };
  if (/^ens:/i.test(value) || (!value.includes('://') && /\.eth$/i.test(value))) return { type: 'agent', value: normalizeName(value) };
  let url;
  try { url = new URL(value.includes('://') ? value : `https://${value}`); } catch { throw new Error('invalid_resource'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) throw new Error('https_port_443_required');
  if (!url.hostname.includes('.') || url.hostname.endsWith('.')) throw new Error('invalid_hostname');
  if (url.hostname === 'github.com' && !url.search && !url.hash && /^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname)) {
    return { type: 'repo', value: `${url.origin}${url.pathname.replace(/\/$/, '').toLowerCase()}` };
  }
  if (/^[\d.]+$/.test(url.hostname)) throw new Error('invalid_hostname');
  if (url.href !== `${url.origin}/`) throw new Error('web_origin_only');
  return { type: 'web', value: url.href };
}

export function computeLevels(checks, type) {
  const passed = id => checks.some(c => c.id === id && c.status === 'pass');
  const governed = checks.some(c => c.id === 'wallet.account.type' && c.evidence?.type === 'governed');
  const exposed = checks.some(c => c.id === 'wallet.key.exposed' && c.status === 'fail');
  return {
    endpoints: ['web', 'agent'].includes(type) && passed('web.tls.v13') ? (passed('web.tls.hybrid_kex') ? 2 : 1) : null,
    treasury: passed('vault.pq_codehash') ? 5 : governed ? 1 : exposed ? 0 : null,
  };
}
