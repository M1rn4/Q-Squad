import { getAddress } from 'viem';

export const PAYMENT_CHAIN = 84532;
const chainHex = `0x${PAYMENT_CHAIN.toString(16)}`;
const provider = () => (window.ethereum?.request ? window.ethereum : null);
const fail = (code, details) => Object.assign(new Error(code), details);
const account = accounts => (Array.isArray(accounts) && /^0x[0-9a-fA-F]{40}$/.test(accounts[0] ?? '') ? getAddress(accounts[0]) : null);

export const sameWallet = (first, second) => typeof first === 'string' && typeof second === 'string' && first.toLowerCase() === second.toLowerCase();
export const shortWallet = address => `${address.slice(0, 6)}…${address.slice(-4)}`;

async function ask(method, params) {
  const wallet = provider();
  if (!wallet) throw fail('wallet_not_found');
  try { return await wallet.request({ method, ...(params ? { params } : {}) }); } catch (error) {
    if (error?.code === 4001) throw fail('wallet_request_rejected');
    if (error?.code === -32002) throw fail('wallet_request_pending');
    throw fail('wallet_request_failed', { rpcCode: error?.data?.originalError?.code ?? error?.code });
  }
}

export const connectedWallet = () => (provider() ? ask('eth_accounts').then(account, () => null) : Promise.resolve(null));
export const watchWallet = listener => provider()?.on?.('accountsChanged', accounts => listener(account(accounts)));

export async function connectWallet() {
  const address = account(await ask('eth_requestAccounts'));
  if (!address) throw fail('wallet_account_unavailable');
  return address;
}

export async function proveWallet(address, purpose, post) {
  const { message } = await post('/auth/wallet/challenge', { address, purpose });
  const lines = typeof message === 'string' ? message.split('\n') : [];
  const ours = [location.host, location.hostname].some(domain => lines[0] === `${domain} wants you to sign in with your Ethereum account:`);
  const uri = `URI: ${location.origin}`;
  if (!ours || !sameWallet(lines[1], address) || !lines.some(line => line === uri || line.startsWith(`${uri}/`)) ||
    !lines.includes(`Chain ID: ${PAYMENT_CHAIN}`)) throw fail('wallet_challenge_unexpected');
  const text = [...new TextEncoder().encode(message)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const signature = await ask('personal_sign', [`0x${text}`, address]);
  return post(purpose === 'link' ? '/auth/wallet/link' : '/auth/wallet/verify', { message, signature });
}

export async function usePaymentChain() {
  const current = async () => Number(await ask('eth_chainId')) === PAYMENT_CHAIN;
  if (await current()) return;
  try { await ask('wallet_switchEthereumChain', [{ chainId: chainHex }]); } catch (error) {
    if (error.rpcCode !== 4902) throw error;
    await ask('wallet_addEthereumChain', [{ chainId: chainHex, chainName: 'Base Sepolia', rpcUrls: ['https://sepolia.base.org'],
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, blockExplorerUrls: ['https://sepolia.basescan.org'] }]);
  }
  if (!await current()) throw fail('wallet_wrong_network');
}

export async function tokenBalance(asset, owner) {
  const result = await ask('eth_call', [{ to: asset, data: `0x70a08231${owner.slice(2).toLowerCase().padStart(64, '0')}` }, 'latest']);
  if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(result)) throw fail('wallet_balance_unreadable');
  return BigInt(result);
}

export async function signTransfer({ asset, name, version, authorization }) {
  const field = (label, type) => ({ name: label, type });
  const signature = await ask('eth_signTypedData_v4', [authorization.from, JSON.stringify({
    types: {
      EIP712Domain: [field('name', 'string'), field('version', 'string'), field('chainId', 'uint256'), field('verifyingContract', 'address')],
      TransferWithAuthorization: [field('from', 'address'), field('to', 'address'), field('value', 'uint256'),
        field('validAfter', 'uint256'), field('validBefore', 'uint256'), field('nonce', 'bytes32')],
    },
    primaryType: 'TransferWithAuthorization',
    domain: { name, version, chainId: PAYMENT_CHAIN, verifyingContract: asset },
    message: authorization,
  })]);
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw fail('wallet_signature_unsupported');
  return signature;
}
