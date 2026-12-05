import { x402Client } from '@x402/core/client';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { privateKeyToAccount } from 'viem/accounts';
import { verifyReport } from '../../shared/verify.mjs';
import { resolveAgent } from '../../ens/index.mjs';
import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC } from '../../payments/testnet.mjs';
import { sameAddress } from '../../payments/settlement.mjs';
export { beginConnection, pollConnection, connectClient } from './connect.mjs';
export { selectPayee } from '../../ens/payments.mjs';
export { selectSpecialist } from '../../ens/fleet.mjs';

export function createTestnetPayer({ privateKey, network = BASE_SEPOLIA_NETWORK,
  asset = network === BASE_SEPOLIA_NETWORK ? BASE_SEPOLIA_USDC : undefined, payTo, maxAmount = '1000000' }) {
  if (!['eip155:31337', BASE_SEPOLIA_NETWORK].includes(network)) throw new Error('testnet_payments_only');
  if (network === BASE_SEPOLIA_NETWORK && (!/^0x[0-9a-fA-F]{40}$/.test(payTo ?? '') || !sameAddress(asset, BASE_SEPOLIA_USDC))) throw new Error('testnet_payment_recipient_required');
  const buyer = new x402Client().register(network, new ExactEvmScheme(privateKeyToAccount(privateKey)));
  buyer.setSpendControls({ allowedAssets: asset ? [{ network, asset, maxAmountPerPayment: maxAmount }] : undefined, maxAmountPerPayment: '$1' });
  return {
    authorize(required, resourceUrl) {
      const offers = required?.accepts;
      if (required?.x402Version !== 2 || (network === BASE_SEPOLIA_NETWORK && required.resource?.url !== resourceUrl) ||
        !Array.isArray(offers) || offers.length !== 1) throw new Error('invalid_payment_offer');
      const offer = offers[0];
      if (!offer || offer.scheme !== 'exact' || offer.network !== network || (asset && !sameAddress(offer.asset, asset)) ||
        (payTo && !sameAddress(offer.payTo, payTo)) ||
        typeof offer.amount !== 'string' || !/^\d{1,18}$/.test(offer.amount) || BigInt(offer.amount) <= 0n || BigInt(offer.amount) > BigInt(maxAmount) ||
        (network === BASE_SEPOLIA_NETWORK && (offer.extra?.name !== 'USDC' || offer.extra?.version !== '2' || offer.extra?.assetTransferMethod !== 'eip3009' ||
          !Number.isInteger(offer.maxTimeoutSeconds) || offer.maxTimeoutSeconds < 1 || offer.maxTimeoutSeconds > 300))) throw new Error('payment_exceeds_policy');
      return buyer.createPaymentPayload(required);
    },
  };
}

export async function discoverAnalyzer(name, { ensClient, registration } = {}) {
  const agent = await resolveAgent(name, { client: ensClient, registration });
  if (agent.identity.status !== 'pass') throw new Error('analyzer_identity_not_verified');
  const endpoint = agent.endpoints.find(endpoint => endpoint.protocol === 'mcp' && endpoint.status === 'declared');
  if (!endpoint || ![1, 2].includes(agent.keyFingerprints.length)) throw new Error('analyzer_discovery_incomplete');
  const [trustedFingerprint, trustedPqFingerprint] = agent.keyFingerprints;
  return { baseUrl: new URL(endpoint.url).origin, mcpUrl: endpoint.url, trustedFingerprint, ...(trustedPqFingerprint ? { trustedPqFingerprint } : {}),
    payment: agent.payment ?? { status: 'not_observed', accepts: [] },
    fleet: agent.fleet ?? { status: 'absent', specialists: [] },
    ensEvidence: { name: agent.name, chainId: agent.chainId, blockNumber: agent.blockNumber } };
}

export function createAnalyzerClient({ baseUrl = 'http://127.0.0.1:3000', trustedFingerprint, trustedPqFingerprint, privateKey,
  network = 'eip155:84532', asset, payTo, maxAmount = '1000000', apiToken, accountId, source = 'sdk' } = {}) {
  if (!trustedFingerprint) throw new Error('trusted_fingerprint_required');
  const server = new URL(baseUrl);
  if (!/^pqa_[A-Za-z0-9_-]{43}$/.test(apiToken ?? '')) throw new Error('account_connection_required: run q-squad connect');
  if (server.username || server.password) throw new Error('invalid_service_url');
  if (!['https:', 'http:'].includes(server.protocol) || (server.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(server.hostname))) throw new Error('https_service_required');
  const payer = privateKey && (network !== BASE_SEPOLIA_NETWORK || payTo) ? createTestnetPayer({ privateKey, network, asset, payTo, maxAmount }) : null;
  const verify = envelope => {
    verifyReport(envelope, { trustedFingerprint, trustedPqFingerprint });
    if (accountId && envelope.report.accountId !== accountId) throw new Error('report_account_mismatch');
    return envelope;
  };
  const headers = { Authorization: `Bearer ${apiToken}`, 'X-PQ-Client': ['cli', 'mcp', 'sdk'].includes(source) ? source : 'sdk' };
  return {
    async analyze(resource, { profile = 'basic' } = {}) {
      const options = { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ resource, profile }), redirect: 'error', signal: AbortSignal.timeout(60_000) };
      let response = await fetch(new URL('/scan', server), options);
      if (response.status === 402 && profile === 'full') {
        if (!payer) throw new Error('payment_wallet_required');
        const required = await response.json();
        const payload = await payer.authorize(required, new URL('/scan', server).href);
        options.headers['PAYMENT-SIGNATURE'] = Buffer.from(JSON.stringify(payload)).toString('base64');
        const paidRequest = () => fetch(new URL('/scan', server), { ...options, signal: AbortSignal.timeout(65_000) });
        response = await paidRequest().catch(() => paidRequest());
        if (response.status === 502) { await response.body?.cancel(); response = await paidRequest(); }
      }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? `http_${response.status}`);
      return verify(body);
    },
    async getReport(id) {
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('invalid_report_id');
      const response = await fetch(new URL(`/r/${id}.json`, server), { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'report_not_found');
      return verify(result);
    },
    async listReports({ limit = 25, cursor } = {}) {
      const url = new URL('/api/reports', server);
      url.searchParams.set('limit', limit);
      if (cursor) url.searchParams.set('cursor', cursor);
      const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'report_list_failed');
      return result;
    },
    verifyReport: envelope => verifyReport(envelope, { trustedFingerprint, trustedPqFingerprint }),
  };
}
