
import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createPublicClient, createWalletClient, formatEther, getAddress, http, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { BasicFactory, basicFactorySendGasLimit, getOfficialBasicMint, resolveOfficialNetwork } from '@bloxchain/sdk';
import { basicFactoryAbi } from '@bloxchain/sdk/abi';
import catalog from '@bloxchain/contracts/official-deployed-addresses.json' with { type: 'json' };
import { configureTreasury, readTreasuryPolicy, DEFAULT_AGENT_ROLE } from '../particlecs/treasury.mjs';
import { createWalletAnalyzer } from '../app/specialists/wallet.mjs';
import { createEnsClient } from '../ens/config.mjs';
import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC } from '../payments/testnet.mjs';

const execute = process.argv.includes('--execute');
const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const dir = process.env.Q_SQUAD_DEPLOY_DIR ?? '.deploy';
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : dir;
const statePath = `${out}/governed-treasury.json`;
const evidencePath = `${out}/governed-treasury-evidence.json`;
const TIME_LOCK_SEC = 86_400n;
const GAS_TARGET = { broadcaster: parseEther('0.002'), agent: parseEther('0.001') };
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

const client = createPublicClient({ chain: baseSepolia, transport: http(rpcUrl, { timeout: 20_000 }) });
assert.equal(await client.getChainId(), baseSepolia.id);
const network = resolveOfficialNetwork(catalog, baseSepolia.id);
assert.equal(network.status, 'official');
const { factory: factoryAddress, implementation } = getOfficialBasicMint(network);
const sendGas = basicFactorySendGasLimit(network);
for (const address of [factoryAddress, implementation, BASE_SEPOLIA_USDC]) {
  assert.notEqual(await client.getCode({ address }) ?? '0x', '0x', `No contract at ${address} on Base Sepolia`);
}

const published = await read(`${dir}/sepolia-evidence.json`);
const sepolia = createEnsClient({ rpcUrl: process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com' });
const keys = await read(`${dir}/sepolia.json`);
const addressOf = key => privateKeyToAccount(key).address;
const actors = {
  owner: getAddress((await sepolia.getTransaction({ hash: published.transactionReceipts.publishEns.hash })).from),
  broadcaster: addressOf(keys.broadcasterKey),
  recovery: addressOf(keys.recoveryKey),
  agent: addressOf(keys.agentKey),
};
assert.equal(new Set(Object.values(actors).map(address => address.toLowerCase())).size, 4, 'owner, broadcaster, recovery and agent must be four different keys');

let state = await read(statePath).catch(() => ({ chainId: baseSepolia.id, receipts: {} }));
const save = async () => {
  const temporary = `${statePath}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(temporary, statePath);
};
const mintArgs = [actors.owner, actors.broadcaster, actors.recovery, TIME_LOCK_SEC];
const balances = async () => Object.fromEntries(await Promise.all(Object.entries(actors).map(async ([role, address]) => [role, formatEther(await client.getBalance({ address }))])));
const stub = address => ({ account: { address } });

if (!execute) {
  const fees = await client.estimateFeesPerGas();
  const plan = { mode: 'simulation', chainId: baseSepolia.id, factory: factoryAddress, implementation, token: BASE_SEPOLIA_USDC, actors,
    timeLockPeriodSec: TIME_LOCK_SEC.toString(), testEth: await balances(), maxFeePerGasWei: fees.maxFeePerGas.toString() };
  if (state.treasury) {
    const ctx = { publicClient: client, chain: baseSepolia, account: state.treasury, token: BASE_SEPOLIA_USDC };
    const pending = await configureTreasury(ctx, { ownerWallet: stub(actors.owner), broadcasterWallet: stub(actors.broadcaster), agent: actors.agent, dryRun: true });
    plan.treasury = state.treasury;
    plan.policyTransactionsLeft = pending.planned;
  } else {
    const [simulated, gasEstimate] = await Promise.all([
      client.simulateContract({ address: factoryAddress, abi: basicFactoryAbi, functionName: 'cloneBlox', args: mintArgs, account: actors.owner, gas: sendGas }),
      client.estimateContractGas({ address: factoryAddress, abi: basicFactoryAbi, functionName: 'cloneBlox', args: mintArgs, account: actors.owner }),
    ]);
    plan.mint = { simulated: true, wouldCreate: simulated.result, sendGasLimit: sendGas.toString(), gasEstimate: gasEstimate.toString(),
      worstCaseCostEth: formatEther(sendGas * fees.maxFeePerGas) };
    plan.policy = 'planned against the account once it exists: whitelist the token for transfer(address,uint256), create the ' +
      `${DEFAULT_AGENT_ROLE} role with the agent key, grant it time-locked payout requests only`;
  }
  plan.gasTopUps = Object.fromEntries(Object.entries(GAS_TARGET).map(([role, target]) => [role, formatEther(target)]));
  console.log(JSON.stringify(plan, null, 2));
  process.exit(0);
}

const owner = privateKeyToAccount((await read(`${dir}/owner.wallet.json`)).privateKey);
const broadcaster = privateKeyToAccount(keys.broadcasterKey), agent = privateKeyToAccount(keys.agentKey);
assert.ok(same(owner.address, actors.owner) && same(broadcaster.address, actors.broadcaster) && same(agent.address, actors.agent), 'Local keys do not match the published actors');
const walletOf = account => createWalletClient({ account, chain: baseSepolia, transport: http(rpcUrl, { timeout: 20_000 }) });
const ownerWallet = walletOf(owner), broadcasterWallet = walletOf(broadcaster);

async function transact(label, send) {
  const done = state.receipts[label];
  if (done?.status === 'success') return client.getTransactionReceipt({ hash: done.hash });
  const hash = done?.hash ?? await send();
  state.receipts[label] = { hash };
  await save();
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180_000 });
  state.receipts[label] = { hash, status: receipt.status, block: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() };
  await save();
  console.error(label, hash, receipt.status);
  assert.equal(receipt.status, 'success', `${label} reverted`);
  return receipt;
}

const factory = new BasicFactory(client, ownerWallet, factoryAddress, baseSepolia, sendGas);
if (!state.treasury) {
  const receipt = await transact('mintTreasury', async () => (await factory.cloneBlox(
    { initialOwner: owner.address, broadcaster: broadcaster.address, recovery: actors.recovery, timeLockPeriodSec: TIME_LOCK_SEC }, { from: owner.address })).hash);
  state.treasury = factory.cloneAddressFromReceipt(receipt) ?? assert.fail('The mint receipt has no clone event');
  await save();
}
const treasury = getAddress(state.treasury);
assert.ok(await factory.isClone(treasury), 'The factory does not recognise the account');

for (const [role, account] of [['broadcaster', broadcaster], ['agent', agent]]) {
  if (await client.getBalance({ address: account.address }) >= GAS_TARGET[role] / 2n) continue;
  delete state.receipts[`fundGas:${role}`];
  await transact(`fundGas:${role}`, () => ownerWallet.sendTransaction({ to: account.address, value: GAS_TARGET[role] }));
}

const ctx = { publicClient: client, chain: baseSepolia, account: treasury, token: BASE_SEPOLIA_USDC, maxTxGas: BasicFactory.MAX_TX_GAS };
let setup, setupError;
try { setup = await configureTreasury(ctx, { ownerWallet, broadcasterWallet, agent: agent.address }); }
catch (error) { setupError = error; setup = error.partial ?? { txs: [] }; }
state.policyTxs = [...(state.policyTxs ?? []), ...setup.txs.map(tx => ({ kind: tx.kind, actions: tx.actions, hash: tx.hash, status: tx.status,
  block: tx.blockNumber, gasUsed: tx.gasUsed, inner: tx.inner.map(row => row.status) }))];
await save();
if (setupError) throw setupError;

const policy = await readTreasuryPolicy(client, treasury, BASE_SEPOLIA_USDC, { chain: baseSepolia });
const role = policy.agentRoles.find(entry => entry.name === DEFAULT_AGENT_ROLE);
assert.ok(same(policy.owner, owner.address) && same(policy.recovery, actors.recovery));
assert.equal(policy.timeLockPeriodSec, TIME_LOCK_SEC.toString());
assert.deepEqual(policy.whitelistedTransferTargets.map(getAddress), [getAddress(BASE_SEPOLIA_USDC)]);
assert.deepEqual(role.wallets.map(getAddress), [agent.address]);
assert.deepEqual(role.transferActions, ['EXECUTE_TIME_DELAY_REQUEST']);
const analysis = await createWalletAnalyzer({ client, bloxchainFactory: factoryAddress })({ address: treasury });
assert.equal(analysis.type, 'governed');

const evidence = { chainId: baseSepolia.id, network: BASE_SEPOLIA_NETWORK, treasury, factory: factoryAddress, implementation, token: BASE_SEPOLIA_USDC,
  owner: policy.owner, broadcasters: policy.broadcasters, recovery: policy.recovery, timeLockPeriodSec: policy.timeLockPeriodSec,
  agent: { address: agent.address, role: role.name, roleHash: role.roleHash, transferActions: role.transferActions },
  whitelistedTransferTargets: policy.whitelistedTransferTargets, tokenBalance: policy.tokenBalance, pendingCount: policy.pendingCount,
  verificationBlock: analysis.blockNumber, transactions: { ...state.receipts, policy: state.policyTxs },
  explorer: `https://sepolia.basescan.org/address/${treasury}` };
await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify(evidence, null, 2));
