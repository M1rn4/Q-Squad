import { createApp } from './server.mjs';
import { createLocalSigner } from './signing.mjs';
import { createPostgresDatabase, initializePostgres } from './postgres.mjs';
import { createPostgresAccounts } from './accounts-postgres.mjs';
import { createPostgresReportStore } from './store-postgres.mjs';
import { createEnsClient } from '../../ens/config.mjs';
import { resolveAgent } from '../../ens/index.mjs';
import { createWalletAnalyzer } from '../specialists/wallet.mjs';
import { createHostedPayments } from '../../payments/hosted.mjs';
import { createHostedPaidScans } from './paid-scans-postgres.mjs';
import { createGithubRepositoryEvaluator } from '../specialists/repo.mjs';
import { BACKUP_DEMO_TARGETS, GITHUB_DEMO_TARGET, WEB_FULL_TARGETS } from '../../shared/checks.mjs';
import { HttpError } from './auth-secrets.mjs';
import { selectPayee } from '../../ens/payments.mjs';
import { FLEET_KEY, selectSpecialist } from '../../ens/fleet.mjs';
import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC } from '../../payments/testnet.mjs';
import { createPublicClient, erc20Abi, http } from 'viem';
import { readTreasuryPolicy } from '../../particlecs/treasury.mjs';
import { baseSepolia } from 'viem/chains';

const BLOXCHAIN_FACTORY = '0xd0b7fb73518a6f02a06213c909ecb9f410c48da8';
const SELLER_NAME = 'q-squad.eth';
const PAYEE_TTL_MS = 60_000, PAYEE_STALE_MS = 600_000, PAYEE_RETRY_DELAYS_MS = [300, 900];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const failure = error => `${error.name}: ${String(error.shortMessage ?? error.message).replace(/https?:\/\/\S+/g, '[url]').slice(0, 160)}`;

export function createEnsPayee({ client, name = SELLER_NAME, registration, now = Date.now, retryDelaysMs = PAYEE_RETRY_DELAYS_MS, sleep = pause, graceOnFinal = true,
  onRetry = error => console.warn('ens_payee_retry', failure(error)) }) {
  let cached, pending;
  const read = async () => {
    const resolved = await resolveAgent(name, { client, registration });
    const verified = resolved.identity.status === 'pass';
    const address = verified ? selectPayee(resolved.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC }) : null;
    if (address) return { address, resolved };
    throw Object.assign(new Error('ens_payee_missing'), { final: resolved.identity.status === 'fail' || (verified && resolved.payment.status !== 'not_observed') });
  };
  return function payee() {
    if (cached && now() - cached.readAt < PAYEE_TTL_MS) return Promise.resolve(cached);
    pending ??= (async () => {
      try {
        for (let attempt = 0; ; attempt += 1) {
          try {
            cached = { ...await read(), readAt: now() };
            return cached;
          } catch (error) {
            if (cached && now() - cached.readAt < PAYEE_STALE_MS && (graceOnFinal || !error.final)) return cached;
            if (error.final || attempt >= retryDelaysMs.length) throw error;
            onRetry(error);
            await sleep(retryDelaysMs[attempt]);
          }
        }
      } finally { pending = undefined; }
    })();
    return pending;
  };
}

export function createEnsPayments({ payee, build, name = SELLER_NAME }) {
  let current, address;
  const active = () => { if (!current) throw new HttpError(503, 'payment_recipient_unavailable'); return current; };
  return {
    mode: 'base-sepolia-x402', recipientSource: `ens:${name}`,
    async refresh() {
      let next;
      try { next = await payee(); } catch { current = undefined; throw new HttpError(503, 'payment_recipient_unavailable'); }
      if (!current || next.address !== address) { current = build(next.address); address = next.address; }
    },
    get offer() { return active().offer; },
    inspect: (...args) => active().inspect(...args), required: (...args) => active().required(...args),
    verify: (...args) => active().verify(...args), block: () => active().block(),
    settle: (...args) => active().settle(...args), recover: (...args) => active().recover(...args),
  };
}

export function createSpecialistAnalyzer({ payee, treasuryAnalyzer, client, registration,
  member = entry => createEnsPayee({ client, name: entry.name, registration: { ...registration, agentId: entry.agentId }, graceOnFinal: false }) }) {
  const members = new Map();
  const hire = async type => {
    const front = await payee();
    const entry = selectSpecialist(front.resolved.fleet, type, front.resolved.name);
    if (!entry) return { front, agent: front };
    const key = `${entry.name}#${entry.agentId}`;
    if (!members.has(key)) members.set(key, member(entry));
    const agent = await members.get(key)();
    if (agent.address.toLowerCase() !== front.address.toLowerCase()) throw new Error('specialist_payee_mismatch');
    return { front, agent, entry };
  };
  const analyze = async ({ type } = {}) => {
    try {
      const { front, agent: { address, resolved }, entry } = await hire(type);
      const account = await treasuryAnalyzer({ address });
      if (!account.governance) throw new Error('specialist_governance_unverified');
      return {
        name: resolved.name, chainId: resolved.chainId, ensBlock: resolved.blockNumber, resolver: resolved.resolver,
        registry: resolved.identity.registry, agentId: resolved.identity.agentId,
        ...(entry ? { fleet: { parent: front.resolved.name, record: FLEET_KEY, handles: entry.handles } } : {}),
        payment: { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC, source: 'ens:payment-preference' },
        treasury: { address: account.address, chainId: account.chainId, block: account.blockNumber, ...account.governance },
      };
    } catch {
      throw new HttpError(503, 'specialist_provenance_unavailable');
    }
  };
  analyze.check = async (type, door) => {
    let hired;
    try { hired = await hire(type); } catch { throw new HttpError(503, 'specialist_unavailable'); }
    if (door !== undefined && hired.entry?.label !== door) throw new HttpError(422, 'specialist_does_not_take_this_target');
  };
  analyze.door = async label => {
    let fleet;
    try { ({ fleet } = (await payee()).resolved); } catch { throw new HttpError(503, 'specialist_unavailable'); }
    if (fleet?.status !== 'observed' || !fleet.specialists.some(entry => entry.label === label)) throw new HttpError(404, 'specialist_not_listed');
  };
  return analyze;
}
