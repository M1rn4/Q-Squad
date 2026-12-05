
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createPublicClient, createWalletClient, custom, decodeErrorResult, encodeFunctionData, formatEther, getAddress, http, parseEther, parseEventLogs, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { packetToBytes } from 'viem/ens';
import { resolveAgent } from '../ens/index.mjs';
import { accountConsent } from '../ens/accounts.mjs';
import { selectPayee } from '../ens/payments.mjs';
import { ENSV2_SEPOLIA, applyFleetReceipt, fleetResolverAbi, helperAbi, nextFleetStep, pruneSpecialistStep, registryAbi, specialistName } from '../ens/fleet.mjs';
import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC } from '../payments/testnet.mjs';
import seller from '../mcp/client/seller.json' with { type: 'json' };

const argument = flag => { const index = process.argv.indexOf(flag); return index === -1 ? undefined : process.argv[index + 1]; };
const execute = process.argv.includes('--execute'), fork = process.argv.includes('--fork'), prune = argument('--prune');
assert.ok(!(execute && fork), 'Choose --fork or --execute');
const upstream = process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const dir = process.env.Q_SQUAD_DEPLOY_DIR ?? '.deploy';
const out = argument('--out') ?? (fork ? `${dir}-rehearsal` : dir);
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const dns = name => toHex(packetToBytes(name));

const SPECIALISTS = [
  { label: 'web', handles: ['web'], writes: 'agent-context', title: 'Q-Squad · Web specialist',
    description: 'Observes the TLS and HTTPS configuration of a public website and reports what a quantum computer would break and how to fix it.' },
  { label: 'repo', handles: ['repo'], writes: 'agent-context', title: 'Q-Squad · Code specialist',
    description: 'Builds a sample of a GitHub repository in an isolated VM and reports the quantum-breakable cryptography it uses and how to migrate.' },
  { label: 'backup', handles: ['backup'], writes: 'agent-context', title: 'Q-Squad · Backup specialist',
    description: 'Reads the header of an encrypted backup in the age format and reports whether a quantum computer could unwrap its file key and how to fix it.' },
];
const context = (specialist, parent) => [
  `${specialistName(specialist.label, parent)} is a specialist of ${parent}. It takes ${specialist.handles.join(' and ')} targets.`,
  specialist.description,
  'Call the analyze_resource tool at the agent-endpoint[mcp] record with profile "full". The reply is an x402 quote.',
  'Asset and chain: the payment-preference record. Payee: the address record for that chain. Analyses are signed with the keys in q-squad.keys.',
].join('\n');

let rpcUrl = upstream, child;
if (fork) {
  const port = Number(argument('--fork-port') ?? 8577);
  child = spawn('anvil', ['--fork-url', upstream, '--host', '127.0.0.1', '--port', String(port), '--silent'], { stdio: ['ignore', 'ignore', 'inherit'] });
  process.on('exit', () => child.kill());
  rpcUrl = `http://127.0.0.1:${port}`;
}
let floor = 0n;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const node = http(rpcUrl, { timeout: 60_000, retryCount: fork ? 20 : 1, retryDelay: 250 })({ chain: sepolia });
const transport = custom({ async request({ method, params }) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const atFloor = floor && ['eth_call', 'eth_estimateGas', 'eth_getBalance', 'eth_getCode'].includes(method) && [undefined, 'latest'].includes(params[1]);
      const result = await node.request({ method, params: atFloor ? [params[0], toHex(floor), ...params.slice(2)] : params });
      const head = method === 'eth_blockNumber' ? BigInt(result) : method === 'eth_getBlockByNumber' && params[0] === 'latest' && result ? BigInt(result.number) : floor;
      if (head < floor) throw new Error('node is behind: block not found');
      return result;
    } catch (error) {
      if (attempt >= 12 || !/not found|unknown block|is behind/i.test(`${error.message} ${error.details ?? ''}`)) throw error;
      await wait(1_500);
    }
  }
} }, { retryCount: 0 });
const client = createPublicClient({ chain: sepolia, transport, ccipRead: false });
assert.equal(await client.getChainId(), sepolia.id);

const parent = seller.name, parentLabel = parent.split('.')[0];
const owner = getAddress(await client.readContract({ address: ENSV2_SEPOLIA.ethRegistry, abi: registryAbi, functionName: 'findOwner', args: [parentLabel] }));
const front = await resolveAgent(parent, { client, registration: seller.registration });
assert.equal(front.identity.status, 'pass', 'The parent name must verify before it can list specialists');
const payTo = selectPayee(front.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC });
const mcpUrl = front.endpoints.find(endpoint => endpoint.protocol === 'mcp' && endpoint.status === 'declared')?.url;
assert.ok(payTo && mcpUrl && front.keyFingerprints.length === 2, 'The parent name must publish its payee, endpoint and signing keys');
const shared = { mcpUrl, keyFingerprints: front.keyFingerprints, payment: { chainId: 84532, asset: BASE_SEPOLIA_USDC, payTo } };

const keysPath = `${dir}/ens-fleet-keys.json`, statePath = `${out}/ens-fleet-evidence.json`;
await mkdir(out, { recursive: true });
let keys = fork ? {} : await read(keysPath).catch(() => ({}));
const live = fork ? await read(`${dir}/ens-fleet-evidence.json`).catch(() => null) : null;
const state = await read(statePath).catch(() => live?.wallets ?
  { progress: live.progress, receipts: [], consents: live.consents, wallets: live.wallets, boundaryProved: live.boundaryProved } : { progress: {}, receipts: [] });
if (fork || execute) {
  for (const { label } of SPECIALISTS) if (execute || !state.wallets?.[label]) keys[label] ??= generatePrivateKey();
  if (execute) await writeFile(keysPath, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
}
const accounts = Object.fromEntries(Object.entries(keys).map(([label, key]) => [label, privateKeyToAccount(key)]));
const wallets = Object.fromEntries(SPECIALISTS.map(({ label }) => [label, accounts[label]?.address ?? state.wallets?.[label]]));
state.consents ??= {};
for (const { label } of SPECIALISTS) {
  if (!accounts[label] || state.consents[label]) continue;
  const expiresAt = ((await client.getBlock()).timestamp + 180n * 86_400n).toString();
  const typed = accountConsent({ name: specialistName(label, parent), ensChainId: sepolia.id, accountChainId: sepolia.id, account: accounts[label].address, expiresAt });
  state.consents[label] = { chainId: sepolia.id, expiresAt, signature: await accounts[label].signTypedData(typed) };
}
const spec = { parent, owner, shared, specialists: SPECIALISTS.filter(({ label }) => wallets[label]).map(specialist => ({ ...specialist, wallet: wallets[specialist.label],
  context: context(specialist, parent), consent: state.consents[specialist.label] })) };

const summary = { mode: execute ? 'execute' : fork ? 'fork-rehearsal' : 'read-only', chainId: sepolia.id, parent, owner, payTo, mcpUrl,
  ownerBalance: formatEther(await client.getBalance({ address: owner })), specialists: Object.fromEntries(SPECIALISTS.map(({ label }) => [specialistName(label, parent), wallets[label] ?? 'wallet created on --execute'])) };

if (!fork && !execute) {
  const first = spec.specialists.length ? await nextFleetStep({ client, spec, progress: state.progress }) : null;
  const next = prune ? await pruneSpecialistStep({ client, parent, owner, label: prune }) : first;
  console.log(JSON.stringify({ ...summary, next: !next ? 'deploy the name\'s own registry' : next.done ? 'nothing to do' : { id: next.id, to: next.to, signer: next.signer } }, null, 2));
  process.exit(0);
}

let ownerAccount;
if (execute) {
  ownerAccount = privateKeyToAccount((await read(`${dir}/owner.wallet.json`)).privateKey);
  assert.equal(ownerAccount.address, owner, 'The owner key file does not own the name');
} else {
  await client.request({ method: 'anvil_impersonateAccount', params: [owner] });
  await client.request({ method: 'anvil_setBalance', params: [owner, toHex(parseEther('1'))] });
  for (const [label, wallet] of Object.entries(wallets)) if (!accounts[label] && wallet) await client.request({ method: 'anvil_impersonateAccount', params: [wallet] });
}
const walletFor = signer => createWalletClient({ chain: sepolia, transport,
  account: signer.kind === 'owner' ? (ownerAccount ?? owner) : (accounts[signer.label] ?? wallets[signer.label]) });
const transmit = async (signer, request) => {
  for (let attempt = 0; ; attempt += 1) {
    try { return await walletFor(signer).sendTransaction(request); } catch (error) {
      if (!execute || attempt >= 5 || !/insufficient funds|nonce too low/i.test(`${error.details} ${error.message}`)) throw error;
      await wait(5_000);
    }
  }
};
const send = async (label, signer, request, { expect = 'success' } = {}) => {
  const hash = await transmit(signer, request);
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 240_000 });
  if (receipt.blockNumber > floor) floor = receipt.blockNumber;
  state.receipts.push({ step: label, from: receipt.from, hash, status: receipt.status, block: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() });
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  console.error(label, hash, receipt.status, `gas ${receipt.gasUsed}`);
  assert.equal(receipt.status, expect, `${label} should be ${expect}`);
  return receipt;
};
const fund = async label => {
  if (await client.getBalance({ address: wallets[label] }) < parseEther('0.0015')) await send(`fund:${label}`, { kind: 'owner' }, { to: wallets[label], value: parseEther('0.003') });
};
const grow = async () => {
  for (let count = 0; count < 60; count += 1) {
    const step = await nextFleetStep({ client, spec, progress: state.progress });
    if (step.done) return step.done;
    if (step.signer.kind === 'specialist') await fund(step.signer.label);
    const receipt = await send(step.id, step.signer, { to: step.to, data: step.data, value: step.value });
    state.progress = applyFleetReceipt(state.progress, step, receipt, { parseEventLogs });
    await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  }
  throw new Error('fleet_did_not_converge');
};
const observe = async fleet => Object.fromEntries(await Promise.all(fleet.specialists.map(async ({ name, agentId }) => {
  const resolved = await resolveAgent(name, { client, registration: { ...seller.registration, agentId } });
  return [name, { identity: resolved.identity.status, reason: resolved.identity.reason, agentId, resolver: resolved.resolver ?? null,
    accounts: (resolved.accounts ?? []).map(({ address, verified, reason }) => ({ address, verified, reason })),
    mcpUrl: resolved.endpoints.find(endpoint => endpoint.protocol === 'mcp' && endpoint.status === 'declared')?.url ?? null,
    payTo: resolved.payment ? selectPayee(resolved.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC }) : null }];
})));
state.wallets = wallets;

if (prune && !fork) {
  const step = await pruneSpecialistStep({ client, parent, owner, label: prune });
  if (!step.done) await send(step.id, step.signer, { to: step.to, data: step.data, value: step.value });
  console.log(JSON.stringify({ ...summary, pruned: specialistName(prune, parent) }, null, 2));
  process.exit(0);
}

const fleet = await grow();
const canonical = await client.readContract({ address: ENSV2_SEPOLIA.universalHelper, abi: helperAbi, functionName: 'findCanonicalRegistry', args: [dns(parent)] });
assert.equal(canonical.toLowerCase(), fleet.registry.toLowerCase(), 'The name\'s registry is not canonical');
const listed = await observe(fleet);
for (const [name, seen] of Object.entries(listed)) assert.deepEqual([seen.identity, seen.payTo, seen.accounts.map(account => account.reason), seen.mcpUrl],
  ['pass', payTo, ['consent_verified'], `${mcpUrl}/${name.split('.')[0]}`], `${name} does not verify`);

const proof = {};
if (!state.boundaryProved) {
  const [actor, neighbour] = [fleet.specialists.at(-1), fleet.specialists[0]];
  const call = (functionName, args) => encodeFunctionData({ abi: fleetResolverAbi, functionName, args });
  const refusal = async (to, data) => client.call({ account: actor.wallet, to, data }).then(() => null, error => {
    const raw = error.walk?.(cause => cause.data)?.data; return raw ? decodeErrorResult({ abi: fleetResolverAbi, data: raw }).errorName : 'reverted'; });
  await fund(actor.label);
  const signer = { kind: 'specialist', label: actor.label };
  const own = call('setText', [dns(actor.name), 'agent-context', `${context(SPECIALISTS.find(s => s.label === actor.label), parent)}\nStatus: accepting orders.`]);
  const payee = call('setAddress', [dns(actor.name), 2147568180n, actor.wallet]);
  const other = call('setText', [dns(neighbour.name), 'agent-context', 'taken over']);
  await send(`boundary:${actor.label}:updates-own-context`, signer, { to: actor.resolver, data: own });
  proof.ownPayeeChange = await refusal(actor.resolver, payee);
  await send(`boundary:${actor.label}:own-payee-change-rejected`, signer, { to: actor.resolver, data: payee, gas: 200_000n }, { expect: 'reverted' });
  proof.neighbourRecordChange = await refusal(neighbour.resolver, other);
  await send(`boundary:${actor.label}:neighbour-record-rejected`, signer, { to: neighbour.resolver, data: other, gas: 200_000n }, { expect: 'reverted' });
  assert.deepEqual([proof.ownPayeeChange, proof.neighbourRecordChange], ['EACUnauthorizedAccountRoles', 'EACUnauthorizedAccountRoles']);
  state.boundaryProved = proof;
}

let lifecycle;
if (fork) {
  const label = fleet.specialists.at(-1).label, name = specialistName(label, parent);
  const step = await pruneSpecialistStep({ client, parent, owner, label });
  await send(step.id, step.signer, { to: step.to, data: step.data, value: step.value });
  const gone = (await observe(fleet))[name];
  const again = await grow();
  const back = (await observe(again))[name];
  lifecycle = { pruned: name, whilePruned: gone, afterRegrow: back };
  assert.notEqual(gone.identity, 'pass'); assert.equal(back.identity, 'pass');
}

const gas = state.receipts.reduce((total, receipt) => total + BigInt(receipt.gasUsed), 0n);
const evidence = { ...summary, ensBlock: (await client.getBlockNumber()).toString(), registry: fleet.registry, canonical: true, fleetRecord: fleet.specialists.map(({ label, agentId, handles }) => ({ label, agentId, handles })),
  specialists: listed, boundary: state.boundaryProved, ...(lifecycle ? { lifecycle } : {}), transactions: state.receipts.length, gasUsed: gas.toString(),
  ownerBalanceAfter: formatEther(await client.getBalance({ address: owner })), receipts: state.receipts, progress: state.progress, wallets };
await writeFile(statePath, `${JSON.stringify({ ...state, ...evidence }, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify({ ...evidence, receipts: undefined, progress: undefined }, null, 2));
child?.kill();
process.exit(0);
