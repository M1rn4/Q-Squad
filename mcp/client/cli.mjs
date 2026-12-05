#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyReport } from '../../shared/verify.mjs';
import { createEnsClient } from '../../ens/config.mjs';
import { resolveAgent, normalizeName } from '../../ens/index.mjs';
import { prepareAgentRecords } from '../../ens/records.mjs';
import { ENS_CHAIN } from '../../ens/config.mjs';
import { initClient, loadBuyer, loadClient } from './local-config.mjs';
import { createMcpServer } from '../server/index.mjs';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { connectClient } from './connect.mjs';
import { createBuyerMcp } from './buyer.mjs';
import { TEST_PRICE } from '../../payments/testnet.mjs';
import { buyerConfigPath, setupBuyer, showFleet } from './setup.mjs';
import { launchAgent } from './launch-agent.mjs';
import { saveReport } from './analysis-view.mjs';
import { readBalance } from './balance.mjs';
import { showFunding } from './qr.mjs';
import { install, INSTALL_USAGE } from './install.mjs';
import { runGuide } from './guide.mjs';
import { banner } from './banner.mjs';
import { displayPath } from './paths.mjs';

try {
  const [command, argument, fingerprint] = process.argv.slice(2);
  if (process.stdout.isTTY && !['buyer-mcp', 'mcp'].includes(command) && !process.argv.includes('--json')) console.log(banner());
  if (!command && process.stdin.isTTY && process.stdout.isTTY) {
    await runGuide();
  } else if (command === 'setup') {
    await setupBuyer({ file: argument?.startsWith('--') ? undefined : argument, prepareOnly: process.argv.includes('--prepare-only') });
  } else if (command === 'fleet') {
    await showFleet();
  } else if (command === 'agent') {
    await launchAgent({ resource: argument, file: fingerprint ?? buyerConfigPath(), cliPath: fileURLToPath(import.meta.url) });
  } else if (command === 'buyer-order') {
    const { buy, maxAmount, reportsDir } = await loadBuyer(argument);
    if (BigInt(maxAmount) < BigInt(TEST_PRICE)) throw new Error('buyer_budget_outside_configured_limit');
    let attempted = false;
    const server = createBuyerMcp({ maxAmount: TEST_PRICE, reportsDir, buy: async order => {
      if (attempted || order.resource !== fingerprint || order.maxAmount !== TEST_PRICE) throw new Error('order_outside_user_authorization');
      attempted = true;
      return buy({ ...order, onProgress: step => console.error(JSON.stringify(step)) });
    } });
    await server.connect(new StdioServerTransport());
  } else if (command === 'init') {
    console.log(JSON.stringify(await initClient({ file: argument, baseUrl: process.argv[4] }), null, 2));
  } else if (command === 'connect') {
    await connectClient(argument ?? process.env.Q_SQUAD_CONFIG ?? 'client.json');
  } else if (command === 'mcp') {
    const client = await loadClient(argument, { source: 'mcp' });
    const server = createMcpServer({ scan: ({ resource, profile }) => client.analyze(resource, { profile }), getReport: client.getReport, listReports: client.listReports, verify: client.verifyReport });
    await server.connect(new StdioServerTransport());
  } else if (command === 'ens') {
    const [action, name, configPath] = process.argv.slice(3);
    const config = configPath ? JSON.parse(await readFile(configPath, 'utf8')) : {};
    const chain = config.chainId ? { ...ENS_CHAIN, id: config.chainId } : ENS_CHAIN;
    const client = createEnsClient({ rpcUrl: config.rpcUrl, chain, universalResolverAddress: config.universalResolverAddress });
    if (action === 'resolve') {
      console.log(JSON.stringify(await resolveAgent(name, { client, registration: config.registrations?.[normalizeName(name)] }), null, 2));
    } else if (action === 'records') {
      console.log(JSON.stringify(await prepareAgentRecords({ client, name, ...config.records }), null, 2));
    } else throw new Error('Usage: ens resolve|records <name> [config.json]');
  } else if (command === 'scan') {
    const configPath = process.env.Q_SQUAD_CONFIG ?? 'client.json';
    const client = await loadClient(configPath, { source: 'cli' });
    console.log(JSON.stringify(await client.analyze(argument, { profile: process.argv.includes('--full') ? 'full' : 'basic' }), null, 2));
  } else if (command === 'buy') {
    const configPath = buyerConfigPath();
    const buyerArgs = process.argv.slice(4);
    const { buy, reportsDir } = await loadBuyer(configPath, buyerArgs.find(value => !value.startsWith('--')));
    const buyer = await buy({ resource: argument, onProgress: status => console.error(JSON.stringify(status)) });
    console.log(buyerArgs.includes('--json') ? JSON.stringify(buyer, null, 2) : (await saveReport(reportsDir, buyer)).text);
  } else if (command === 'balance') {
    const { address } = await loadBuyer(argument?.startsWith('--') || !argument ? buyerConfigPath() : argument);
    await readBalance({ address, wait: process.argv.includes('--wait') });
  } else if (command === 'qr') {
    showFunding((await loadBuyer(argument ?? buyerConfigPath())).address);
  } else if (command === 'install') {
    await install(argument, { profile: fingerprint ?? buyerConfigPath() });
  } else if (command === 'buyer-mcp') {
    const configPath = argument ?? buyerConfigPath();
    const server = createBuyerMcp(await loadBuyer(configPath, process.argv[4]));
    await server.connect(new StdioServerTransport());
  } else if (command === 'analyses') {
    const client = await loadClient(argument ?? process.env.Q_SQUAD_CONFIG ?? 'client.json', { source: 'cli' });
    console.log(JSON.stringify(await client.listReports(), null, 2));
  } else if (command === 'verify') {
    const envelope = JSON.parse(await readFile(argument, 'utf8'));
    console.log(JSON.stringify(verifyReport(envelope, { trustedFingerprint: fingerprint, trustedPqFingerprint: process.argv[5] }), null, 2));
  } else throw new Error(`Usage: setup [buyer.json] [--prepare-only] | fleet | balance [buyer.json] [--wait] | qr [buyer.json] | ${INSTALL_USAGE} | agent <resource> [buyer.json] | init [config.json] [service-url] | connect [config.json] | scan <resource> [--full] | buy <resource> [seller.json] [--json] | buyer-mcp [config.json] [seller.json] | analyses [config.json] | mcp [config.json] | verify <file.json> <trusted-key-fingerprint> | ens resolve|records <name> [config.json]`);
} catch (error) {
  const missing = error.code === 'ENOENT' && error.path;
  console.error(!missing ? error.message : resolve(missing) === resolve(buyerConfigPath())
    ? 'No buyer yet. Run "npx q-squad" to create one.' : `File not found: ${displayPath(missing)}`);
  process.exitCode = 1;
}
