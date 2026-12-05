
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createWalletClient, decodeErrorResult, encodeFunctionData, formatEther, getAddress, http, parseEther, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { packetToBytes } from 'viem/ens';
import { createEnsClient } from '../ens/config.mjs';
import { resolveAgent } from '../ens/index.mjs';
import { resolverAbi } from '../ens/abi.mjs';
import { encodePaymentPreference, paymentCoinType, selectPayee, PAYMENT_PREFERENCE_KEY } from '../ens/payments.mjs';
import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC } from '../payments/testnet.mjs';
import seller from '../mcp/client/seller.json' with { type: 'json' };

const argument = flag => { const index = process.argv.indexOf(flag); return index === -1 ? undefined : process.argv[index + 1]; };
const execute = process.argv.includes('--execute');
const rpcUrl = process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const dir = process.env.Q_SQUAD_DEPLOY_DIR ?? '.deploy';
const evidencePath = `${argument('--out') ?? dir}/ens-payment-evidence.json`;
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const published = await read(`${dir}/sepolia-evidence.json`);
const treasury = getAddress(argument('--treasury') ?? (await read(`${dir}/governed-treasury-evidence.json`).catch(() => ({}))).treasury ?? assert.fail('Pass --treasury 0x…'));
const service = (process.env.PUBLIC_ORIGIN ?? 'https://q-squad.vercel.app').replace(/\/$/, '');

const client = createEnsClient({ rpcUrl });
assert.equal(await client.getChainId(), sepolia.id);
const name = seller.name, dnsName = toHex(packetToBytes(name));
const resolver = await client.getEnsResolver({ name });
assert.equal(resolver.toLowerCase(), published.resolver.toLowerCase(), 'The name no longer uses the resolver this script was written for');
const coinType = paymentCoinType(84532);
const preference = encodePaymentPreference([{ chainId: 84532, asset: BASE_SEPOLIA_USDC }]);
const call = (functionName, args) => encodeFunctionData({ abi: resolverAbi.filter(item => item.name !== 'setText' || item.inputs[0].type === 'bytes'), functionName, args });
const contextSetter = call('setText', [dnsName, 'agent-context', '']);

const health = await (await fetch(new URL('/health', service), { signal: AbortSignal.timeout(10_000) })).json();
const context = [
  `${name} is a security analysis service that other agents hire.`,
  'Call the analyze_resource tool at the agent-endpoint[mcp] record with profile "full". The reply is an x402 quote.',
  `Price: ${Number(health.checkout?.amount ?? 0) / 1e6} test USDC per analysis. Asset and chain: the payment-preference record. Payee: the address record for that chain.`,
  'Analyses are signed with the keys in the q-squad.keys record. Verify both signatures before acting on an analysis.',
  `Targets offered today: ${(health.checkout?.targets ?? []).join(', ')}.`,
].join('\n');

let ownerAddress = getAddress(published.transactionReceipts ? (await client.getTransaction({ hash: published.transactionReceipts.publishEns.hash })).from : assert.fail('owner unknown'));
let agentAddress = privateKeyToAccount((await read(`${dir}/sepolia.json`)).agentKey).address;
const ownerCalls = [
  call('setData', [dnsName, PAYMENT_PREFERENCE_KEY, preference]),
  call('setAddress', [dnsName, coinType, treasury]),
  call('grantSetterRoles', [contextSetter, agentAddress]),
];
const [, resource, roleBitmap] = await client.readContract({ address: resolver, abi: resolverAbi, functionName: 'decodeSetter', args: [contextSetter] });
const agentAllowed = { address: resolver, abi: resolverAbi, functionName: 'setText', args: [dnsName, 'agent-context', context] };
const agentRejected = { address: resolver, abi: resolverAbi, functionName: 'setAddress', args: [dnsName, coinType, agentAddress] };

await client.simulateContract({ address: resolver, abi: resolverAbi, functionName: 'multicall', args: [ownerCalls], account: ownerAddress });
const before = await resolveAgent(name, { client, registration: seller.registration });
const plan = {
  mode: execute ? 'execute' : 'simulation', chainId: sepolia.id, name, resolver, owner: ownerAddress, agent: agentAddress, treasury,
  records: { [PAYMENT_PREFERENCE_KEY]: preference, [`address[coinType ${coinType}]`]: treasury },
  delegation: { record: 'agent-context', resource: toHex(resource), roleBitmap: toHex(roleBitmap), grantee: agentAddress,
    alreadyGranted: await client.readContract({ address: resolver, abi: resolverAbi, functionName: 'hasRoles', args: [resource, roleBitmap, agentAddress] }) },
  agentContext: { bytes: Buffer.byteLength(context) },
  currentPayee: selectPayee(before.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC }),
  balances: { owner: formatEther(await client.getBalance({ address: ownerAddress })), agent: formatEther(await client.getBalance({ address: agentAddress })) },
};
if (!execute) {
  const refused = await client.simulateContract({ ...agentRejected, account: agentAddress }).then(() => false, () => true);
  assert.ok(refused, 'The agent key must not be able to change the payee');
  console.log(JSON.stringify({ ...plan, ownerMulticallSimulated: true, agentPayeeChangeRefused: refused }, null, 2));
  process.exit(0);
}

const owner = privateKeyToAccount((await read(`${dir}/owner.wallet.json`)).privateKey);
const agent = privateKeyToAccount((await read(`${dir}/sepolia.json`)).agentKey);
assert.equal(owner.address, ownerAddress); assert.equal(agent.address, agentAddress);
const wallet = account => createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) });
const receipts = {};
const send = async (label, request, { expect = 'success' } = {}) => {
  const hash = await request();
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180_000 });
  receipts[label] = { hash, status: receipt.status, block: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() };
  console.error(label, hash, receipt.status);
  assert.equal(receipt.status, expect, `${label} should be ${expect}`);
  return receipt;
};

await send('publishPaymentRecords', () => wallet(owner).writeContract({ address: resolver, abi: resolverAbi, functionName: 'multicall', args: [ownerCalls] }));
if (await client.getBalance({ address: agent.address }) < parseEther('0.0015')) {
  await send('fundAgentGas', () => wallet(owner).sendTransaction({ to: agent.address, value: parseEther('0.002') }));
}
await send('agentUpdatesOwnRecord', () => wallet(agent).writeContract(agentAllowed));
const refusal = await client.call({ account: agent.address, to: resolver, data: encodeFunctionData(agentRejected) }).then(() => null, error => error.walk(cause => cause.data)?.data ?? null);
await send('agentPayeeChangeRejected', () => wallet(agent).writeContract({ ...agentRejected, gas: 200_000n }), { expect: 'reverted' });

const after = await resolveAgent(name, { client, registration: seller.registration });
const payee = selectPayee(after.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC });
assert.equal(payee, treasury);
assert.equal(after.identity.status, 'pass');
const evidence = { ...plan, mode: 'executed', receipts, payeeAfter: payee, ensBlock: after.blockNumber,
  rejection: refusal ? decodeErrorResult({ abi: resolverAbi, data: refusal }).errorName : 'reverted',
  agentContextSha256: after.context.sha256 };
await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify(evidence, null, 2));
