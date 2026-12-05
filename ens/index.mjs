import { createHash } from 'node:crypto';
import { decodeFunctionResult, encodeFunctionData, toHex, zeroAddress } from 'viem';
import { normalize, namehash, packetToBytes } from 'viem/ens';
import { resolverAbi, universalAbi } from './abi.mjs';
import { verifyIdentity } from './identity.mjs';
import { resolveAccounts } from './accounts.mjs';
import { resolvePayment } from './payments.mjs';
import { FLEET_KEY, parseFleet } from './fleet.mjs';

export function normalizeName(input) {
  if (typeof input !== 'string' || input.length > 255) throw new Error('invalid_ens_name');
  const name = normalize(input.trim().replace(/^ens:/i, ''));
  if (!name.includes('.')) throw new Error('invalid_ens_name');
  return name;
}

function endpoint(raw, protocol) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    // Discovery only: never fetch arbitrary agent endpoint URLs here.
    if (url.protocol !== 'https:' || url.username || url.password || raw.length > 2048) return { protocol, status: 'unsupported' };
    return { protocol, status: 'declared', url: url.href };
  } catch { return { protocol, status: 'invalid' }; }
}

export async function resolveAgent(nameInput, { client, registration } = {}) {
  if (!client) throw new Error('ens_client_required');
  const name = normalizeName(nameInput);
  const chainId = await client.getChainId();
  if (chainId !== client.chain.id) throw new Error('rpc_chain_mismatch');
  const block = await client.getBlock();
  const blockNumber = block.number;
  const resolver = await client.getEnsResolver({ name, blockNumber });
  if (resolver === zeroAddress) return { name, chainId, blockNumber: blockNumber.toString(), identity: { status: 'fail', reason: 'name_has_no_resolver' }, endpoints: [], accounts: [] };
  const readText = async key => {
    const text = await client.getEnsText({ name, key, blockNumber, strict: true });
    if (text && text.length > 16_384) throw new Error('ens_record_too_large');
    return text;
  };
  const readData = async key => {
    const [result] = await client.readContract({
      address: client.chain.contracts.ensUniversalResolver.address, abi: universalAbi, functionName: 'resolve',
      args: [toHex(packetToBytes(name)), encodeFunctionData({ abi: resolverAbi, functionName: 'data', args: [namehash(name), key] })], blockNumber,
    });
    const bytes = decodeFunctionResult({ abi: resolverAbi, functionName: 'data', data: result });
    if (bytes.length > 32_770) throw new Error('ens_record_too_large');
    return bytes;
  };
  const [address, context, mcp, web, keys, identity, accountsResult, payment, fleet] = await Promise.all([
    client.getEnsAddress({ name, blockNumber, strict: true }), readText('agent-context'),
    readText('agent-endpoint[mcp]'), readText('agent-endpoint[web]'), readText('q-squad.keys'),
    verifyIdentity({ client, name, registration, readText, blockNumber }),
    resolveAccounts({ client, name, readData, blockNumber, now: Number(block.timestamp) }).then(accounts => ({ accounts, status: 'observed' }), () => ({ accounts: [], status: 'not_observed' })),
    resolvePayment({ client, name, readData, blockNumber }).catch(() => ({ status: 'not_observed', accepts: [] })),
    // Specialists the name runs as subnames. A failed read is not an empty list.
    readText(FLEET_KEY).then(parseFleet, () => ({ status: 'not_observed', recordKey: FLEET_KEY, specialists: [] })),
  ]);
  let keyFingerprints = [];
  try {
    const parsed = JSON.parse(keys);
    if (Array.isArray(parsed) && parsed.length <= 8 && parsed.every(key => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key))) keyFingerprints = parsed;
  } catch { /* Missing or malformed key records do not become a trust anchor. */ }
  return {
    name, chainId, blockNumber: blockNumber.toString(), resolver,
    paymentAddress: address, identity, keyFingerprints,
    context: { present: Boolean(context), sha256: context ? createHash('sha256').update(context).digest('hex') : null },
    endpoints: [endpoint(mcp, 'mcp'), endpoint(web, 'web')].filter(Boolean),
    accounts: accountsResult.accounts, accountsStatus: accountsResult.status, payment, fleet,
    trust: 'rpc_observation', ccipRead: 'disabled',
  };
}
