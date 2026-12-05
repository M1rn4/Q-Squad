import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';

export function createEnsClient({ rpcUrl = process.env.SEPOLIA_RPC_URL, chain = sepolia, universalResolverAddress } = {}) {
  if (chain.id === 31337) chain = { ...chain, contracts: { ...chain.contracts,
    ensUniversalResolver: { ...chain.contracts.ensUniversalResolver, ...(universalResolverAddress ? { address: universalResolverAddress } : {}), blockCreated: 0 } } };
  else if (universalResolverAddress) throw new Error('resolver_override_local_only');
  return createPublicClient({ chain, transport: http(rpcUrl, { timeout: 8_000, retryCount: 0 }), ccipRead: false });
}

// Read-only clients follow viem's canonical upgradeable proxy, never a pinned implementation.
export const ENS_CHAIN = sepolia;
