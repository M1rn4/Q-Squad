import { createInterface } from 'node:readline/promises';
import { TEST_PRICE } from '../../payments/testnet.mjs';
import { readBalance } from './balance.mjs';
import { install, TARGETS } from './install.mjs';
import { FAUCET } from './qr.mjs';
import { buyerConfigPath, linkBuyer, prepareBuyer } from './setup.mjs';

const ASK = 'Buy a Q-Squad analysis for www.wikipedia.org';

export async function runGuide({ file = buyerConfigPath(), notify = console.log, input = process.stdin, output = process.stdout } = {}) {
  const terminal = createInterface({ input, output });
  terminal.on('SIGINT', () => { terminal.close(); process.exit(130); });
  try {
    notify('Q-Squad · your agent buys a signed post-quantum analysis and mitigation plan. Testnet only, no real funds.');
    notify('\nStep 1 of 4 · Find the squad in ENS and prepare your test wallet');
    const buyer = await prepareBuyer({ file, notify });

    notify('\nStep 2 of 4 · Fund the wallet with test USDC on Base Sepolia');
    const skip = new AbortController();
    const onEnter = () => skip.abort();
    terminal.once('line', onEnter);
    const balance = await readBalance({ address: buyer.address, wait: true, signal: skip.signal, timeoutMs: 900_000, notify,
      hint: 'Press Enter to continue without waiting.' });
    terminal.off('line', onEnter);
    const funded = balance >= BigInt(TEST_PRICE);
    if (!funded) notify(`Not funded yet. The address stays the same, so you can send test USDC later: ${FAUCET}`);

    notify('\nStep 3 of 4 · Add the buyer tool to your agent');
    const names = Object.keys(TARGETS);
    names.forEach((name, index) => notify(`  ${index + 1}) ${TARGETS[name]}`));
    const answer = await terminal.question('Type the numbers to install, separated by spaces, or press Enter to skip: ');
    const installed = [];
    for (const name of [...new Set(answer.match(/[1-9]/g) ?? [])].map(digit => names[digit - 1]).filter(Boolean)) {
      try { installed.push(await install(name, { profile: buyer.path, notify })); }
      catch (error) { notify(error.message); }
    }

    notify('\nStep 4 of 4 · My analyses on the website (optional, needs a sign-in)');
    if (/^y/i.test((await terminal.question('File the analyses of this buyer under My analyses? [y/N] ')).trim())) await linkBuyer({ ...buyer, notify });

    notify('');
    if (!funded) notify(`First send test USDC to ${buyer.address}, then check it with: npx q-squad balance --wait`);
    const apps = installed.length > 1 ? `${installed.slice(0, -1).join(', ')} or ${installed.at(-1)}` : installed[0];
    if (apps) notify(`Next: open ${apps}${installed.includes(TARGETS['claude-desktop']) ? ' (quit and reopen Claude Desktop first)' : ''} and ask: "${ASK}"`);
    else notify('Next: run "npx q-squad buy www.wikipedia.org", or add the tool to your agent later with "npx q-squad install claude-desktop".');
  } finally { terminal.close(); }
}
