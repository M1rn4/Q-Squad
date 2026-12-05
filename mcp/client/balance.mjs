
import { createPublicClient, erc20Abi, formatUnits, http } from 'viem';
import { baseSepolia } from 'viem/chains';
import { BASE_SEPOLIA_USDC, TEST_PRICE } from '../../payments/testnet.mjs';

export async function readBalance({ address, wait = false, notify = console.log, intervalMs = 2000, timeoutMs = 180_000 }) {
  const client = createPublicClient({ chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com', { timeout: 8000 }) });
  const read = () => client.readContract({ address: BASE_SEPOLIA_USDC, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
  let balance = await read();
  notify(`Wallet ${address} on Base Sepolia`);
  if (wait && balance < BigInt(TEST_PRICE)) {
    notify('Waiting for test USDC (faucet: https://faucet.circle.com/) ...');
    const deadline = Date.now() + timeoutMs;
    while (balance < BigInt(TEST_PRICE) && Date.now() < deadline) {
      await new Promise(done => setTimeout(done, intervalMs));
      balance = await read().catch(() => balance);
    }
  }
  const reports = balance / BigInt(TEST_PRICE);
  notify(`Balance: ${formatUnits(balance, 6)} test USDC · enough for ${reports} ${reports === 1n ? 'analysis' : 'analyses'} at ${formatUnits(BigInt(TEST_PRICE), 6)} each`);
  return balance;
}
