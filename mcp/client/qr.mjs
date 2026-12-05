import { renderUnicodeCompact } from 'uqr';

export const FAUCET = 'https://faucet.circle.com/';

export function fundingQr(address, { color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR } = {}) {
  return renderUnicodeCompact(address, { border: 2 }).split('\n')
    .map(line => color ? `\x1b[97;40m${line}\x1b[0m` : line).join('\n');
}

export function showFunding(address, notify = console.log) {
  notify(`Base Sepolia test wallet: ${address}`);
  notify(fundingQr(address));
  notify(`Scan the code to copy the address, then send it test USDC on Base Sepolia · faucet: ${FAUCET}`);
}
