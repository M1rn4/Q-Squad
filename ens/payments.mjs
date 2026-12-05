import { getAddress, isAddress } from 'viem';
import { toCoinType } from 'viem/ens';

// ENSIP-31: accepted payment assets, as concatenated ERC-7930 Interoperable Addresses.
export const PAYMENT_PREFERENCE_KEY = 'payment-preference';
const MAX_ENTRIES = 32;

const hexChain = chainId => {
  const id = BigInt(chainId);
  if (id <= 0n || id > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('invalid_payment_chain');
  const raw = id.toString(16);
  return raw.padStart(Math.ceil(raw.length / 2) * 2, '0');
};

// ERC-7930 version 1, chain type eip155. A missing asset is the chain's native asset.
export function encodePaymentEntry({ chainId, asset }) {
  if (asset != null && !isAddress(asset)) throw new Error('invalid_payment_asset');
  const chain = hexChain(chainId);
  const target = asset ? `14${asset.slice(2).toLowerCase()}` : '00';
  return `0x00010000${(chain.length / 2).toString(16).padStart(2, '0')}${chain}${target}`;
}

export function encodePaymentPreference(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) throw new Error('invalid_payment_preference');
  return `0x${entries.map(entry => encodePaymentEntry(entry).slice(2)).join('')}`;
}

// A malformed entry invalidates the whole record, as ENSIP-31 requires.
export function decodePaymentPreference(data) {
  if (typeof data !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(data) || data.length > 2 + 2 * 4096) throw new Error('invalid_payment_preference');
  const bytes = Buffer.from(data.slice(2), 'hex');
  const entries = [];
  for (let offset = 0; offset < bytes.length;) {
    if (bytes.length - offset < 6 || entries.length >= MAX_ENTRIES || bytes.readUInt16BE(offset) !== 1) throw new Error('invalid_payment_preference');
    const chainType = bytes.readUInt16BE(offset + 2);
    const referenceEnd = offset + 5 + bytes[offset + 4];
    if (referenceEnd >= bytes.length) throw new Error('invalid_payment_preference');
    const reference = bytes.subarray(offset + 5, referenceEnd);
    const end = referenceEnd + 1 + bytes[referenceEnd];
    if (end > bytes.length || (!reference.length && end === referenceEnd + 1)) throw new Error('invalid_payment_preference');
    const target = bytes.subarray(referenceEnd + 1, end);
    if (chainType === 0) {
      if (!reference.length || reference.length > 6 || reference[0] === 0 || ![0, 20].includes(target.length)) throw new Error('invalid_payment_preference');
      const chainId = Number(BigInt(`0x${reference.toString('hex')}`));
      entries.push({ network: `eip155:${chainId}`, chainId, asset: target.length ? getAddress(`0x${target.toString('hex')}`) : null });
    } else {
      // Valid ERC-7930, but this client only pays on EVM chains.
      entries.push({ network: null, chainType: `0x${chainType.toString(16).padStart(4, '0')}`, asset: null });
    }
    offset = end;
  }
  return entries;
}

// ENSIP-11 coin type of an EVM chain; the receiving address is a separate per-chain record.
export const paymentCoinType = chainId => toCoinType(chainId);

export async function resolvePayment({ client, name, readData, blockNumber }) {
  const raw = await readData(PAYMENT_PREFERENCE_KEY);
  if (raw === '0x') return { status: 'absent', recordKey: PAYMENT_PREFERENCE_KEY, accepts: [] };
  let entries;
  try { entries = decodePaymentPreference(raw); }
  catch { return { status: 'malformed', recordKey: PAYMENT_PREFERENCE_KEY, accepts: [] }; }
  const payees = new Map();
  await Promise.all([...new Set(entries.filter(entry => entry.network).map(entry => entry.chainId))].map(async chainId => {
    // No fallback to the default address: a chain without its own record has no payee.
    const address = await client.getEnsAddress({ name, coinType: paymentCoinType(chainId), blockNumber, strict: true });
    payees.set(chainId, address && /^0x[0-9a-fA-F]{40}$/.test(address) && !/^0x0{40}$/.test(address) ? getAddress(address) : null);
  }));
  return { status: 'observed', recordKey: PAYMENT_PREFERENCE_KEY,
    accepts: entries.map(entry => entry.network ? { ...entry, coinType: paymentCoinType(entry.chainId).toString(), payTo: payees.get(entry.chainId) } : entry) };
}

// The earliest listed entry for an asset is the recipient's preferred chain for it.
export function selectPayee(payment, { network, asset }) {
  if (payment?.status !== 'observed') return null;
  const entry = payment.accepts.find(item => item.network === network && item.asset && asset && item.asset.toLowerCase() === asset.toLowerCase());
  return entry?.payTo ?? null;
}
