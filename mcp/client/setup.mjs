import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createEnsClient } from '../../ens/config.mjs';
import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC, TEST_PRICE } from '../../payments/testnet.mjs';
import { sameAddress } from '../../payments/settlement.mjs';
import { discoverAnalyzer, selectPayee } from './sdk.mjs';
import { connectClient } from './connect.mjs';
import { defaultSeller, initClient, readConfigIfPresent } from './local-config.mjs';
import { protectWallet, protectionNote } from './wallet.mjs';
import { FAUCET, fundingQr } from './qr.mjs';
import { displayPath } from './paths.mjs';

export const buyerConfigPath = () => process.env.Q_SQUAD_CONFIG ?? resolve(homedir(), '.q-squad', 'buyer.json');

export async function showFleet({ notify = console.log, seller = defaultSeller,
  ensClient = createEnsClient({ rpcUrl: process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com' }) } = {}) {
  const front = await discoverAnalyzer(seller.name, { ensClient, registration: seller.registration });
  notify(`${seller.name} · ERC-8004 #${seller.registration.agentId} · verified · ENS block ${front.ensEvidence.blockNumber}`);
  if (front.fleet.status !== 'observed') {
    return notify(front.fleet.status === 'absent' ? 'No specialists listed: the name takes every order itself.' : 'The list of specialists cannot be read: orders are refused.');
  }
  const rows = await Promise.all(front.fleet.specialists.map(async entry => {
    const name = `${entry.label}.${seller.name}`;
    const member = await discoverAnalyzer(name, { ensClient, registration: { ...seller.registration, agentId: entry.agentId } }).catch(error => {
      if (!error.message.startsWith('analyzer_')) throw error;
      return null;
    });
    return [name, entry.handles.join(', '), `#${entry.agentId}`, member ? `verified · ${member.mcpUrl}` : 'NOT IN ENS right now · orders refused, nothing is paid'];
  }));
  notify('Specialists listed by the name (takes · ERC-8004 agent · status in ENS · endpoint):');
  const width = column => Math.max(...rows.map(row => row[column].length));
  for (const row of rows) notify(`  ${row.map((cell, column) => column < 3 ? cell.padEnd(width(column)) : cell).join('  ')}`);
}

export async function prepareBuyer({ file = buyerConfigPath(), notify = console.log, seller = defaultSeller } = {}) {
  const path = resolve(file);
  const existing = await readConfigIfPresent(path);
  const ensClient = createEnsClient({ rpcUrl: process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com' });
  const specialist = await discoverAnalyzer(seller.name, { ensClient, registration: seller.registration });
  const endpoint = new URL(specialist.mcpUrl);
  if (endpoint.pathname !== '/mcp' || endpoint.search || endpoint.hash || !specialist.trustedPqFingerprint) throw new Error('specialist_identity_mismatch');
  const service = specialist.baseUrl;
  const payTo = selectPayee(specialist.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC });
  if (!payTo) throw new Error('specialist_payment_preference_missing');

  const verifyHealth = health => {
    const offer = health.checkout;
    if (health.signingKeyFingerprint !== specialist.trustedFingerprint ||
        health.pqSigningKeyFingerprint !== specialist.trustedPqFingerprint ||
        offer?.network !== BASE_SEPOLIA_NETWORK || !sameAddress(offer.asset, BASE_SEPOLIA_USDC) ||
        !sameAddress(offer.recipient, payTo) || offer.amount !== TEST_PRICE) throw new Error('specialist_checkout_policy_mismatch');
  };
  if (existing) {
    if (existing.baseUrl !== service || existing.walletPath !== `${path}.wallet.json` ||
        existing.network !== BASE_SEPOLIA_NETWORK || !sameAddress(existing.asset, BASE_SEPOLIA_USDC) ||
        existing.maxAmount !== TEST_PRICE) throw new Error('buyer_profile_mismatch');
    const response = await fetch(new URL('/health', service), { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error('service_not_available');
    verifyHealth(await response.json());
  } else {
    await initClient({ file: path, baseUrl: service, verifyHealth, pinSeller: false });
  }
  const wallet = await protectWallet(`${path}.wallet.json`);
  notify(`Verified ${seller.name} · ERC-8004 #${seller.registration.agentId} · ENS block ${specialist.ensEvidence.blockNumber}`);
  notify(`From ENS: endpoint ${specialist.mcpUrl} · payee ${payTo} (USDC on Base Sepolia)`);
  if (specialist.fleet.status === 'observed') notify(`Specialists listed by the name: ${specialist.fleet.specialists.map(entry => `${entry.label}.${seller.name} (${entry.handles.join(', ')})`).join(' · ')}`);
  notify(`Base Sepolia test wallet: ${wallet.address}`);
  notify(protectionNote(wallet));
  notify(fundingQr(wallet.address));
  notify(`Test USDC faucet: ${FAUCET}`);
  notify(`Local buyer profile: ${displayPath(path)}`);
  return { path, service, address: wallet.address };
}

export async function linkBuyer({ path, service, notify = console.log }) {
  const profile = await readConfigIfPresent(path);
  if (profile?.apiToken) {
    const response = await fetch(new URL('/auth/me', service), {
      headers: { Authorization: `Bearer ${profile.apiToken}` }, redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const { user } = await response.json();
      if (user.id !== profile.accountId) throw new Error('buyer_account_mismatch');
      notify('This buyer is already linked to My analyses.');
      return false;
    }
    if (response.status !== 401) throw new Error('buyer_connection_unavailable');
  }
  await connectClient(path, { notify, name: 'Q-Squad external buyer' });
  return true;
}

export async function setupBuyer({ file = buyerConfigPath(), prepareOnly = false, notify = console.log, seller = defaultSeller } = {}) {
  const buyer = await prepareBuyer({ file, notify, seller });
  if (prepareOnly) {
    notify('Wallet-only buyer ready. Once funded it can order and pay without an account; run setup again to also file its analyses under My analyses.');
    return;
  }
  if (await linkBuyer({ ...buyer, notify })) notify('Buyer ready. Run q-squad agent backup:legacy with this profile.');
}
