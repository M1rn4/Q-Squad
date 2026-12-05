import { parseAbi, parseEventLogs } from 'viem';

const tokenAbi = parseAbi([
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

export const sameAddress = (value, address) => typeof value === 'string' && value.toLowerCase() === address.toLowerCase();

export async function confirmSettlement(chain, { transaction, payer, nonce, asset, payTo, amount }) {
  const receipt = await chain.waitForTransactionReceipt({ hash: transaction, timeout: 12_000, retryCount: 0 });
  if (receipt.status !== 'success') throw new Error('payment_transaction_reverted');
  const logs = receipt.logs.filter(log => sameAddress(log.address, asset));
  const used = parseEventLogs({ abi: tokenAbi, logs, eventName: 'AuthorizationUsed' })
    .some(log => sameAddress(log.args.authorizer, payer) && log.args.nonce.toLowerCase() === nonce.toLowerCase());
  const transferred = parseEventLogs({ abi: tokenAbi, logs, eventName: 'Transfer' })
    .some(log => sameAddress(log.args.from, payer) && sameAddress(log.args.to, payTo) && log.args.value === BigInt(amount));
  if (!used || !transferred) throw new Error('payment_receipt_mismatch');
  return receipt.blockNumber.toString();
}
