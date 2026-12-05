import { HTTPFacilitatorClient } from '@x402/core/http';
import { createPublicClient, getAddress, http, parseAbi, zeroAddress } from 'viem';
import { baseSepolia } from 'viem/chains';
import { BASE_SEPOLIA_USDC, BASE_SEPOLIA_NETWORK, TEST_PRICE } from './testnet.mjs';
import { confirmSettlement, sameAddress } from './settlement.mjs';

const tokenAbi = parseAbi([
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
]);

export function createHostedPayments({ recipient, rpcUrl = 'https://sepolia.base.org',
  facilitator = new HTTPFacilitatorClient({ url: 'https://www.x402.org/facilitator', timeoutMs: 20_000 }) }) {
  const payTo = getAddress(recipient);
  if (payTo === zeroAddress) throw new Error('invalid_testnet_recipient');
  const chain = createPublicClient({ chain: baseSepolia, transport: http(rpcUrl, { timeout: 5000, retryCount: 0 }) });
  const offer = Object.freeze({
    scheme: 'exact', network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC,
    amount: TEST_PRICE, payTo, maxTimeoutSeconds: 300,
    extra: { name: 'USDC', version: '2', assetTransferMethod: 'eip3009' },
  });
  const inspect = (payment, resourceUrl) => {
    const accepted = payment?.accepted;
    const auth = payment?.payload?.authorization;
    if (payment?.x402Version !== 2 || payment.resource?.url !== resourceUrl ||
      !accepted || !auth || typeof payment.payload.signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(payment.payload.signature) ||
      accepted.scheme !== offer.scheme || accepted.network !== offer.network || accepted.amount !== offer.amount ||
      !sameAddress(accepted.asset, offer.asset) || !sameAddress(accepted.payTo, offer.payTo) ||
      !sameAddress(auth.to, offer.payTo) || auth.value !== offer.amount ||
      typeof auth.from !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(auth.from) ||
      typeof auth.nonce !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(auth.nonce) ||
      typeof auth.validAfter !== 'string' || !/^\d{1,12}$/.test(auth.validAfter) ||
      typeof auth.validBefore !== 'string' || !/^\d{1,12}$/.test(auth.validBefore)) return null;
    return { payer: getAddress(auth.from.toLowerCase()), nonce: auth.nonce.toLowerCase() };
  };
  const readSettlement = async (hash, authorization) => {
    await confirmSettlement(chain, { transaction: hash, ...authorization, asset: offer.asset, payTo, amount: offer.amount });
    return { success: true, transaction: hash, network: offer.network, payer: authorization.payer, amount: offer.amount, asset: offer.asset, payTo };
  };
  return {
    mode: 'base-sepolia-x402', offer, inspect,
    required(resourceUrl, resource) {
      return { x402Version: 2, error: 'Payment required', resource: {
        url: resourceUrl, description: `Full post-quantum analysis for ${resource}`, mimeType: 'application/json',
      }, accepts: [offer] };
    },
    verify: payment => facilitator.verify(payment, offer),
    async block() { return String(await chain.getBlockNumber({ cacheTime: 0 })); },
    async settle(payment, authorization) {
      const result = await facilitator.settle(payment, offer);
      if (!result.success || result.network !== offer.network || !/^0x[0-9a-fA-F]{64}$/.test(result.transaction)) throw new Error('payment_settlement_failed');
      return readSettlement(result.transaction, authorization);
    },
    async recover(authorization, fromBlock) {
      const [event] = await chain.getContractEvents({
        address: offer.asset, abi: tokenAbi, eventName: 'AuthorizationUsed',
        args: { authorizer: authorization.payer, nonce: authorization.nonce },
        fromBlock: BigInt(fromBlock), strict: true,
      });
      return event ? readSettlement(event.transactionHash, authorization) : null;
    },
  };
}
