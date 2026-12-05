import { getAddress, isAddress, keccak256, BaseError, ContractFunctionRevertedError } from 'viem';
import { createHash } from 'node:crypto';
import { normalize } from 'viem/ens';
import { identityAbi } from './abi.mjs';

export function registryRecordKey({ chainId, registry, agentId }) {
  const id = BigInt(chainId);
  if (id <= 0n || !isAddress(registry) || !/^(0|[1-9][0-9]*)$/.test(String(agentId))) throw new Error('invalid_registry_reference');
  // ERC-7930: version 1, chain type eip155, variable chain reference, 20-byte EVM address.
  const rawHex = id.toString(16);
  const chainHex = rawHex.padStart(Math.ceil(rawHex.length / 2) * 2, '0');
  const reference = `0x00010000${(chainHex.length / 2).toString(16).padStart(2, '0')}${chainHex}14${registry.slice(2).toLowerCase()}`;
  return `agent-registration[${reference}][${agentId}]`;
}

export async function verifyIdentity({ client, name, registration, readText, blockNumber }) {
  if (!registration) return { status: 'not_observed', reason: 'registry_reference_required' };
  if (Number(registration.chainId) !== client.chain.id) return { status: 'not_observed', reason: 'registry_chain_not_supported' };
  const key = registryRecordKey(registration);
  const [attestation, code] = await Promise.all([readText(key), client.getCode({ address: registration.registry, blockNumber })]);
  if (!attestation) return { status: 'fail', reason: 'ens_registration_record_missing', recordKey: key };
  if (!code || code === '0x') return { status: 'fail', reason: 'identity_registry_contract_missing', recordKey: key };
  let owner, uri, agentWallet;
  try {
    [owner, uri, agentWallet] = await Promise.all(['ownerOf', 'tokenURI', 'getAgentWallet'].map(functionName =>
      client.readContract({ address: registration.registry, abi: identityAbi, functionName, args: [BigInt(registration.agentId)], blockNumber })));
  } catch (error) {
    const reverted = error instanceof BaseError ? error.walk(cause => cause instanceof ContractFunctionRevertedError) : null;
    if (reverted?.data?.errorName === 'ERC721NonexistentToken') return { status: 'fail', reason: 'agent_not_registered', recordKey: key };
    throw error;
  }
  // Fully on-chain registration metadata keeps this first version free of target HTTP requests.
  if (typeof uri !== 'string' || uri.length > 48_000 || !uri.startsWith('data:application/json')) {
    return { status: 'not_observed', reason: 'external_registration_uri_not_supported', recordKey: key };
  }
  let metadata, json;
  try {
    const comma = uri.indexOf(',');
    if (comma === -1) throw new Error();
    const body = uri.slice(comma + 1);
    json = uri.slice(0, comma).endsWith(';base64') ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body);
    metadata = JSON.parse(json);
  } catch { return { status: 'fail', reason: 'invalid_registration_metadata', recordKey: key }; }
  const links = Array.isArray(metadata.services) ? metadata.services.filter(s => s?.name === 'ENS') : [];
  const matching = links.some(s => {
    try { return typeof s.endpoint === 'string' && normalize(s.endpoint) === name; } catch { return false; }
  });
  if (metadata.type !== 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1' || !matching) {
    return { status: 'fail', reason: 'registry_ens_claim_mismatch', recordKey: key };
  }
  const registryName = `eip155:${client.chain.id}:${registration.registry}`.toLowerCase();
  if (!Array.isArray(metadata.registrations) || !metadata.registrations.some(entry =>
    String(entry?.agentId) === String(registration.agentId) && typeof entry.agentRegistry === 'string' && entry.agentRegistry.toLowerCase() === registryName)) {
    return { status: 'fail', reason: 'registry_registration_mismatch', recordKey: key };
  }
  return { status: 'pass', reason: 'bidirectional_registration_verified', recordKey: key,
    registry: getAddress(registration.registry), registryCodeHash: keccak256(code), agentId: String(registration.agentId),
    owner: getAddress(owner), agentWallet: getAddress(agentWallet), metadataSha256: createHash('sha256').update(json).digest('hex') };
}
