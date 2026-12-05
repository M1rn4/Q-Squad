import { mkdir, readFile, writeFile, link, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import defaultSeller from './seller.json' with { type: 'json' };
import { createAnalyzerClient, discoverAnalyzer, selectPayee } from './sdk.mjs';
import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC } from '../../payments/testnet.mjs';
import { buyAgentReport } from './buyer.mjs';
import { createEnsClient } from '../../ens/config.mjs';

export { defaultSeller };

const ensClient = () => createEnsClient({ rpcUrl: process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com' });

export async function readConfigIfPresent(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function writePrivateOnce(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
  try { await link(temporary, path); }
  finally { await rm(temporary); }
}

async function openLocalWallet(walletPath) {
  const existing = await readConfigIfPresent(walletPath);
  if (existing) return privateKeyToAccount(existing.privateKey);
  const privateKey = generatePrivateKey();
  try { await writePrivateOnce(walletPath, { privateKey }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return privateKeyToAccount((await readConfigIfPresent(walletPath)).privateKey);
  }
  return privateKeyToAccount(privateKey);
}

export async function initClient({ file = 'client.json', baseUrl = 'http://127.0.0.1:3000', verifyHealth, pinSeller = true } = {}) {
  const path = resolve(file);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try { await readFile(path); throw new Error('configuration_already_exists'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetch(new URL('/health', baseUrl), { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('service_not_available');
  const health = await response.json();
  if (!/^[0-9a-f]{64}$/.test(health.signingKeyFingerprint)) throw new Error('invalid_service_key');
  await verifyHealth?.(health);
  const walletPath = `${path}.wallet.json`;
  const { address } = await openLocalWallet(walletPath);
  const pinned = pinSeller ? { trustedFingerprint: health.signingKeyFingerprint, trustedPqFingerprint: health.pqSigningKeyFingerprint, payTo: health.checkout?.recipient } : {};
  await writePrivateOnce(path, { baseUrl, ...pinned, walletPath, network: health.checkout?.network ?? 'eip155:84532', asset: health.checkout?.asset, maxAmount: health.checkout?.amount ?? '1000000' });
  return { address, configPath: path, faucet: 'https://faucet.circle.com/', trust: pinSeller ? 'Local first-use key; compare fingerprint independently' : 'Seller records resolved from ENS per order', mcp: { command: process.execPath, args: [fileURLToPath(new URL('./cli.mjs', import.meta.url)), 'mcp', path] } };
}

export async function loadClient(file = 'client.json', { source = 'sdk' } = {}) {
  const config = JSON.parse(await readFile(file, 'utf8'));
  const wallet = config.walletPath ? JSON.parse(await readFile(config.walletPath, 'utf8')) : {};
  let seller = {};
  if (config.network === BASE_SEPOLIA_NETWORK) {
    const found = await discoverAnalyzer(defaultSeller.name, { ensClient: ensClient(), registration: defaultSeller.registration }).catch(() => null);
    if (found?.baseUrl === config.baseUrl) {
      const payTo = selectPayee(found.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC });
      seller = { trustedFingerprint: found.trustedFingerprint, trustedPqFingerprint: found.trustedPqFingerprint, ...(payTo ? { payTo } : {}) };
    }
  }
  return createAnalyzerClient({ ...config, ...seller, apiToken: config.apiToken ?? process.env.Q_SQUAD_API_TOKEN, privateKey: wallet.privateKey, source });
}

export async function loadBuyer(file, sellerPath) {
  const [config, seller] = await Promise.all([
    readFile(file, 'utf8').then(JSON.parse), sellerPath ? readFile(sellerPath, 'utf8').then(JSON.parse) : defaultSeller,
  ]);
  if (typeof config.walletPath !== 'string') throw new Error('buyer_wallet_required');
  const { privateKey } = JSON.parse(await readFile(config.walletPath, 'utf8'));
  const maxAmount = config.maxAmount;
  if (typeof maxAmount !== 'string' || !/^\d{1,18}$/.test(maxAmount) || BigInt(maxAmount) <= 0n) throw new Error('buyer_budget_required');
  const baseRpcUrl = process.env.BASE_SEPOLIA_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com';
  return { baseUrl: config.baseUrl, maxAmount, reportsDir: resolve(dirname(resolve(file)), 'analyses'),
    address: privateKeyToAccount(privateKey).address,
    buy({ resource, maxAmount: orderLimit = maxAmount, onProgress }) {
      if (BigInt(orderLimit) > BigInt(maxAmount)) throw new Error('buyer_budget_outside_configured_limit');
      return buyAgentReport({ ...config, privateKey, apiToken: config.apiToken ?? process.env.Q_SQUAD_API_TOKEN,
        sellerName: seller.name, registration: seller.registration, ensClient: ensClient(), baseRpcUrl, resource, maxAmount: orderLimit, onProgress });
    },
  };
}
