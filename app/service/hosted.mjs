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
import { createEvaluator } from '../specialists/evaluator.mjs';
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

function createConfiguredSpecialistAnalyzer({ client, registration, treasury, walletAnalyzer }) {
  return async () => {
    try {
      const resolved = await resolveAgent(SELLER_NAME, { client, registration });
      if (resolved.identity.status !== 'pass' || resolved.paymentAddress?.toLowerCase() !== treasury.toLowerCase()) {
        throw new Error('specialist_ens_binding_mismatch');
      }
      const account = await walletAnalyzer({ address: treasury });
      if (!account.governance) throw new Error('specialist_governance_unverified');
      return {
        name: resolved.name, chainId: resolved.chainId, ensBlock: resolved.blockNumber, resolver: resolved.resolver,
        registry: resolved.identity.registry, agentId: resolved.identity.agentId,
        treasury: { address: account.address, chainId: account.chainId, block: account.blockNumber, ...account.governance },
      };
    } catch {
      throw new HttpError(503, 'specialist_provenance_unavailable');
    }
  };
}

const readPayoutPolicy = async (baseClient, address) => {
  let timer;
  try {
    const policy = await Promise.race([readTreasuryPolicy(baseClient, address, BASE_SEPOLIA_USDC, { chain: baseSepolia }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('policy_read_timeout')), 8_000); })]);
    return { reviewWindowSec: policy.timeLockPeriodSec, transferTargets: policy.whitelistedTransferTargets,
      agents: policy.agentRoles.map(role => ({ role: role.name, wallets: role.wallets, may: role.transferActions })), pendingPayouts: policy.pendingCount };
  } catch { return null; } finally { clearTimeout(timer); }
};

const steady = async (read, settled = () => true, delays = [200, 600]) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const result = await read();
      if (settled(result) || attempt >= delays.length) return result;
    } catch (error) { if (attempt >= delays.length) throw error; }
    await pause(delays[attempt]);
  }
};
const consentRead = member => !member.accounts?.some(account => account.reason === 'consent_verification_failed');

export function createAgentProfile({ client, name = SELLER_NAME, registration, payments, treasuryAnalyzer, baseClient, signer, targets, now = Date.now,
  readPolicy = address => readPayoutPolicy(baseClient, address) }) {
  let cached, lastPolicy;
  const observe = async () => {
    const resolved = await steady(() => resolveAgent(name, { client, registration }), seen => seen.fleet.status !== 'not_observed');
    const payTo = selectPayee(resolved.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC });
    const offer = payments ? await Promise.resolve(payments.refresh?.()).then(() => payments.offer, () => null) : null;
    let treasury = null;
    if (payTo && treasuryAnalyzer) {
      const [account, balance] = await Promise.all([treasuryAnalyzer({ address: payTo }).catch(() => null),
        baseClient.readContract({ address: BASE_SEPOLIA_USDC, abi: erc20Abi, functionName: 'balanceOf', args: [payTo] }).catch(() => null)]);
      if (account) treasury = { address: account.address, chainId: account.chainId, block: account.blockNumber, type: account.type,
        testUsdcBalance: balance === null ? null : balance.toString(), ...(account.governance ?? {}) };
      if (treasury?.type === 'governed') {
        const policy = await readPolicy(payTo) ?? await readPolicy(payTo);
        if (policy) lastPolicy = { address: payTo, policy };
        treasury.policy = policy ?? (lastPolicy?.address === payTo ? lastPolicy.policy : null);
      }
    }
    const fleet = { status: resolved.fleet.status, recordKey: FLEET_KEY, specialists: [] };
    if (resolved.fleet.status === 'observed') fleet.specialists = await Promise.all(resolved.fleet.specialists.map(async entry => {
      const member = await steady(() => resolveAgent(`${entry.label}.${resolved.name}`, { client, registration: { ...registration, agentId: entry.agentId } }), consentRead).catch(() => null);
      const memberPayee = member?.payment ? selectPayee(member.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC }) : null;
      return { name: `${entry.label}.${resolved.name}`, handles: entry.handles, agentId: entry.agentId, resolver: member?.resolver ?? null,
        identity: member?.identity.status ?? 'not_observed', reason: member?.identity.reason ?? 'ens_read_failed',
        mcpUrl: member?.endpoints.find(endpoint => endpoint.protocol === 'mcp' && endpoint.status === 'declared')?.url ?? null, payTo: memberPayee,
        accounts: (member?.accounts ?? []).map(({ address, verified, reason }) => ({ address, verified, reason })),
        hireable: member?.identity.status === 'pass' && Boolean(payTo) && memberPayee?.toLowerCase() === payTo.toLowerCase() };
    }));
    return { at: now(), resolved, payTo, offer, treasury, fleet };
  };
  return async ({ origin }) => {
    if (!cached || now() - cached.at > 30_000) {
      try { cached = await observe(); } catch (error) { if (!cached || now() - cached.at > PAYEE_STALE_MS) throw error; }
    }
    const { resolved, payTo, offer, treasury, fleet } = cached;
    const { identity } = resolved;
    const mcpUrl = resolved.endpoints.find(endpoint => endpoint.protocol === 'mcp' && endpoint.status === 'declared')?.url ?? null;
    const serviceKeys = [signer.fingerprint, signer.pqFingerprint].filter(Boolean);
    const proof = {
      name: resolved.name, observedAt: new Date(cached.at).toISOString(),
      ens: { chainId: resolved.chainId, block: resolved.blockNumber, resolver: resolved.resolver ?? null },
      identity: { status: identity.status, reason: identity.reason, registry: identity.registry ?? null, agentId: identity.agentId ?? null, recordKey: identity.recordKey ?? null },
      endpoints: resolved.endpoints,
      reportSigningKeys: { publishedInEns: resolved.keyFingerprints, usedByService: serviceKeys,
        match: resolved.keyFingerprints.length === serviceKeys.length && serviceKeys.every((key, index) => key === resolved.keyFingerprints[index]) },
      payment: { ...resolved.payment, selected: payTo ? { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC, payTo } : null },
      checkout: offer ? { protocol: 'x402', network: offer.network, asset: offer.asset, amount: offer.amount, payTo: offer.payTo,
        recipientSource: payments.recipientSource ?? 'operator-configured', matchesEns: Boolean(payTo) && offer.payTo.toLowerCase() === payTo.toLowerCase() } : null,
      treasury, fleet, catalog: { targets },
    };
    const card = {
      name: 'Q-Squad', version: '0.1.0',
      description: 'A security analysis service that other agents hire. It inspects a web endpoint, ENS agent, wallet, repository sample or encrypted backup for cryptography that quantum computers will break and returns a signed post-quantum analysis and a mitigation plan.',
      identity: { ens: resolved.name, ensChainId: resolved.chainId, erc8004: identity.status === 'pass' ? { chainId: resolved.chainId, registry: identity.registry, agentId: identity.agentId } : null, proof: `${origin}/api/agent` },
      interfaces: mcpUrl ? [{ protocol: 'mcp', transport: 'streamable-http', url: mcpUrl, tools: ['analyze_resource', 'list_analyses', 'get_analysis', 'verify_analysis'] }] : [],
      skills: [{ id: 'analyze_resource', name: 'Signed post-quantum analysis',
        description: 'Full analysis of one listed target. Returns checks, evidence, the mitigation plan and the settlement receipt, signed with Ed25519 and SLH-DSA.',
        input: { resource: 'string', profile: 'full' }, targets }],
      payment: offer ? { protocol: 'x402', x402Version: 2, scheme: offer.scheme, network: offer.network, asset: offer.asset, amount: offer.amount, payTo: offer.payTo,
        payToSource: `${payments.recipientSource ?? 'operator-configured'} (ENSIP-31 payment-preference and the ENSIP-11 address record)` } : null,
      reportSigningKeys: resolved.keyFingerprints,
      specialists: fleet.specialists.filter(specialist => specialist.hireable).map(({ name, handles, agentId }) => ({ ens: name, handles, agentId })),
    };
    return { proof, card };
  };
}

export async function createHostedApp({ environment = process.env, database } = {}) {
  if (!environment.DATABASE_URL && !database) throw new Error('persistent_database_required');
  if (!environment.SIGNING_KEYS_JSON) throw new Error('persistent_signing_keys_required');
  const publicOrigins = [environment.PUBLIC_ORIGIN].filter(Boolean);
  if (!publicOrigins.length) throw new Error('public_origin_required');
  const store = database ?? createPostgresDatabase(environment.DATABASE_URL);
  await initializePostgres(store);
  const signer = createLocalSigner({ keyMaterial: JSON.parse(environment.SIGNING_KEYS_JSON) });
  const client = createEnsClient({ rpcUrl: environment.SEPOLIA_RPC_URL });
  const registrations = JSON.parse(environment.ENS_REGISTRATIONS_JSON ?? '{}');
  const treasuries = JSON.parse(environment.ENS_TREASURIES_JSON ?? '{}');
  const walletAnalyzer = createWalletAnalyzer({ client, bloxchainFactory: BLOXCHAIN_FACTORY });
  const baseClient = createPublicClient({ chain: baseSepolia, transport: http(environment.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org', { timeout: 8_000, retryCount: 0 }) });
  const treasuryAnalyzer = createWalletAnalyzer({ client: baseClient, bloxchainFactory: BLOXCHAIN_FACTORY });
  const hostedPayments = recipient => createHostedPayments({ recipient, rpcUrl: environment.BASE_SEPOLIA_RPC_URL });
  const payee = !environment.X402_TESTNET_RECIPIENT && registrations[SELLER_NAME] ?
    createEnsPayee({ client, registration: registrations[SELLER_NAME] }) : undefined;
  const payments = payee ? createEnsPayments({ payee, build: hostedPayments }) :
    environment.X402_TESTNET_RECIPIENT ? hostedPayments(environment.X402_TESTNET_RECIPIENT) : undefined;
  const [treasury] = treasuries[SELLER_NAME] ?? [];
  const specialistAnalyzer = payee ? createSpecialistAnalyzer({ payee, treasuryAnalyzer, client, registration: registrations[SELLER_NAME] }) :
    registrations[SELLER_NAME] && treasury ?
      createConfiguredSpecialistAnalyzer({ client, registration: registrations[SELLER_NAME], treasury, walletAnalyzer }) : undefined;
  const accountStore = createPostgresAccounts({ database: store });
  const repositoryTarget = GITHUB_DEMO_TARGET;
  const evaluateRepository = environment.LUXOR_API_KEY && payments ? createGithubRepositoryEvaluator({
    apiKey: environment.LUXOR_API_KEY,
    onObservation: event => console.info('luxor_repository', JSON.stringify(event)),
  }) : undefined;
  const repositoryAnalyzer = evaluateRepository ? async () => {
    await accountStore.limit('luxor:hosted-repository', 2);
    return evaluateRepository();
  } : undefined;
  const fullAllowlist = [...new Set([...publicOrigins.map(origin => new URL(origin).hostname),
    ...Object.keys(registrations), ...WEB_FULL_TARGETS, ...(payments ? BACKUP_DEMO_TARGETS : []), ...(repositoryAnalyzer ? [repositoryTarget] : [])])];
  const agentProfile = registrations[SELLER_NAME] ? createAgentProfile({ client, registration: registrations[SELLER_NAME], payments,
    treasuryAnalyzer, baseClient, signer, targets: payments ? fullAllowlist : [] }) : undefined;
  const evaluator = environment.ANTHROPIC_API_KEY && payments ?
    createEvaluator({ apiKey: environment.ANTHROPIC_API_KEY, model: environment.SELLER_MODEL || undefined }) : undefined;
  return createApp({ signer, publicOrigins, accountStore, repositoryTarget, repositoryAnalyzer, agentProfile, evaluator,
    reportStore: createPostgresReportStore({ database: store }), scanner: {}, payments, fullAllowlist, specialistAnalyzer,
    hostedCheckout: payments ? createHostedPaidScans({ database: store, payments }) : undefined,
    ens: { client, registrations, treasuries }, walletAnalyzer, chainAnalyzers: { [baseSepolia.id]: treasuryAnalyzer } });
}
