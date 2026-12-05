import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createWalletClient, encodeAbiParameters, encodeFunctionData, erc20Abi, formatEther, http, keccak256, parseAbi, parseEther, parseEventLogs, toFunctionSelector, toHex, zeroAddress, zeroHash } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { packetToBytes } from 'viem/ens';
import { BasicFactory, MetaTransactionSigner, SecureOwnable, TxAction } from '@bloxchain/sdk';
import { basicAccountAbi } from '@bloxchain/sdk/abi';
import catalog from '@bloxchain/contracts/official-deployed-addresses.json' with { type: 'json' };
import { createEnsClient } from '../ens/config.mjs';
import { resolveAgent } from '../ens/index.mjs';
import { registryRecordKey } from '../ens/identity.mjs';

const rpcUrl = process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const service = (process.env.PUBLIC_ORIGIN ?? 'https://q-squad.vercel.app').replace(/\/$/, '');
const mcpUrl = `${service}/mcp`;
const label = 'q-squad';
const name = `${label}.eth`;
const dir = process.env.Q_SQUAD_DEPLOY_DIR ?? '.deploy';
const statePath = `${dir}/sepolia.json`;
const execute = process.argv.includes('--execute');
const rotate = process.argv.includes('--rotate');
const cappedRpc = process.argv.includes('--capped-rpc');
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const client = createEnsClient({ rpcUrl });
assert.equal(await client.getChainId(), sepolia.id);
assert.equal(catalog.networks.sepolia.status, 'official');
const factoryAddress = catalog.catalog.contracts.BasicFactory.address;
const factoryGas = BigInt(catalog.networks.sepolia.gas.BasicFactory.sendWithGasLimit);
const registrar = '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3';
const publicResolver = '0xdc4a563d00f5c3012b699794eb9e13a561be386f';
const ensRegistry = '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4';
const ensFactory = '0xda70306c98e97ece36f997a21368e53298572991';
const resolverImplementation = '0x115eb53f0c60696633855f90b138178fb40b2b2c';
const feeToken = '0x240b0316df57887dbbe58b586508b19e633a14aa';
const identityRegistry = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
const duration = 31_536_000n;
const registrarAbi = parseAbi([
  'function isAvailable(string) view returns (bool)',
  'function getRegisterPrice(string,uint64,address) view returns (uint256,uint256)',
  'function makeCommitment(string,address,bytes32,address,address,uint64,bytes32) pure returns (bytes32)',
  'function MIN_COMMITMENT_AGE() view returns (uint64)',
  'function MAX_COMMITMENT_AGE() view returns (uint64)',
  'function commit(bytes32)',
  'function register(string,address,bytes32,address,address,uint64,address,bytes32) returns (uint256)',
]);
const identityAbi = parseAbi([
  'function register() returns (uint256)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
]);
const resolverAbi = parseAbi([
  'function initialize((address account,uint256 roleBitmap)[] grants,bytes[] calls)',
  'function setAddress(bytes name,uint256 coinType,bytes addressBytes)',
  'function setText(bytes name,string key,string value)',
]);
const ensFactoryAbi = parseAbi([
  'function deployProxy(address implementation,uint256 salt,bytes data) returns(address)',
  'event ProxyDeployed(address indexed sender,address indexed proxyAddress,uint256 salt,address implementation)',
]);
const ensRegistryAbi = parseAbi([
  'function findTokenId(string label) view returns (uint256)', 'function ownerOf(uint256 tokenId) view returns (address)',
  'function setResolver(uint256 anyId,address resolver)',
]);
const tokenAbi = [...erc20Abi, ...parseAbi(['function mint(address to,uint256 amount)'])];
const owner = privateKeyToAccount((await read(`${dir}/owner.wallet.json`)).privateKey);
const balance = address => client.getBalance({ address });
const limits = await client.estimateFeesPerGas();
const [eth, available, ...contracts] = await Promise.all([
  balance(owner.address),
  client.readContract({ address: registrar, abi: registrarAbi, functionName: 'isAvailable', args: [label] }),
  ...[registrar, ensRegistry, ensFactory, resolverImplementation, feeToken, identityRegistry, factoryAddress].map(address => client.getCode({ address })),
]);
assert.ok(contracts.every(code => code && code !== '0x'), 'Official Sepolia contract missing');
const [basePrice, premium] = available ? await client.readContract({ address: registrar, abi: registrarAbi,
  functionName: 'getRegisterPrice', args: [label, duration, feeToken] }) : [0n, 0n];
const registrationFee = basePrice + premium;
const budget = (factoryGas + 6_000_000n) * limits.maxFeePerGas + parseEther('0.0001');
console.log(JSON.stringify({ chainId: sepolia.id, name, available, owner: owner.address, sepoliaEth: formatEther(eth),
  registrationFeeMockUsdc: String(registrationFee), gasBudgetEth: formatEther(budget), factoryAddress }));
if (!execute) process.exit(0);
assert.ok(budget <= parseEther('0.05'), 'Sepolia gas budget exceeds 0.05 ETH');

let state;
try { state = await read(statePath); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  assert.ok(available, 'ENS name unavailable');
  assert.ok(eth >= budget, 'Insufficient Sepolia ETH for the initial deployment budget');
  state = { name, owner: owner.address, initialResolver: zeroAddress, secret: generatePrivateKey(), recoveryKey: generatePrivateKey(),
    broadcasterKey: generatePrivateKey(), agentKey: generatePrivateKey(), receipts: {} };
  await writeFile(statePath, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
}
assert.equal(state.name, name);
assert.equal(state.owner, owner.address);
const save = async () => {
  const temporary = `${statePath}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
  await rename(temporary, statePath);
};
const signer = account => createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) });
const wallet = signer(owner);
const recovery = privateKeyToAccount(state.recoveryKey), broadcaster = privateKeyToAccount(state.broadcasterKey);
const agent = privateKeyToAccount(state.agentKey);

async function transact(step, send, expected = 'success') {
  if (!state.receipts[step]) {
    const hash = await send();
    state.receipts[step] = { hash };
    await save();
  }
  const receipt = await client.waitForTransactionReceipt({ hash: state.receipts[step].hash, timeout: 150_000, confirmations: 1 });
  assert.equal(receipt.status, expected, `${step}: ${receipt.transactionHash}`);
  state.receipts[step].status = receipt.status;
  await save();
  console.log(`${step} ${receipt.status} ${receipt.transactionHash}`);
  return receipt;
}

async function write(step, address, abi, functionName, args) {
  return transact(step, async () => {
    const { request } = await client.simulateContract({ account: owner, address, abi, functionName, args });
    return wallet.writeContract(request);
  });
}

const commitArgs = [label, owner.address, state.secret, zeroAddress, state.initialResolver ?? publicResolver, duration, zeroHash];
const commitment = await client.readContract({ address: registrar, abi: registrarAbi, functionName: 'makeCommitment', args: commitArgs });
const commit = state.receipts.registerName ? null : await write('commitName', registrar, registrarAbi, 'commit', [commitment]);
const factory = new BasicFactory(client, wallet, factoryAddress, sepolia, factoryGas);
const mint = await transact('mintTreasury', async () => (await factory.cloneBlox({
  initialOwner: owner.address, broadcaster: broadcaster.address, recovery: recovery.address, timeLockPeriodSec: 86_400n,
}, { from: owner.address, ...(cappedRpc ? { simulationMode: 'skip', gasPrice: limits.maxFeePerGas } : {}) })).hash);
const treasury = factory.cloneAddressFromReceipt(mint);
assert.ok(treasury, 'Bloxchain factory did not emit a clone address');
const identity = await write('registerAgent', identityRegistry, identityAbi, 'register', []);
const registered = parseEventLogs({ abi: identityAbi, logs: identity.logs, eventName: 'Registered' })
  .find(log => log.address.toLowerCase() === identityRegistry.toLowerCase());
assert.ok(registered && registered.args.owner.toLowerCase() === owner.address.toLowerCase());
const agentId = registered.args.agentId;
const registration = { chainId: sepolia.id, registry: identityRegistry, agentId: agentId.toString() };
const cfg = await read(`${dir}/client.json`);
assert.equal(cfg.baseUrl.replace(/\/$/, ''), service);
for (const key of [cfg.trustedFingerprint, cfg.trustedPqFingerprint]) assert.match(key, /^[0-9a-f]{64}$/);
const metadata = {
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
  name: 'Q-Squad',
  description: 'Post-quantum analysis and mitigation plans, hired by ENS name and paid in test USDC.',
  services: [{ name: 'ENS', endpoint: name, version: 'v2' }, { name: 'MCP', endpoint: mcpUrl, version: '2025-06-18' }],
  active: true, x402Support: true, registrations: [{ agentId: Number(agentId), agentRegistry: `eip155:${sepolia.id}:${identityRegistry}` }],
};
assert.ok(Number.isSafeInteger(Number(agentId)));
await write('publishMetadata', identityRegistry, identityAbi, 'setAgentURI',
  [agentId, `data:application/json;base64,${Buffer.from(JSON.stringify(metadata)).toString('base64')}`]);
if (!state.receipts.registerName) {
  const [minAge, maxAge, committed] = await Promise.all([
    client.readContract({ address: registrar, abi: registrarAbi, functionName: 'MIN_COMMITMENT_AGE' }),
    client.readContract({ address: registrar, abi: registrarAbi, functionName: 'MAX_COMMITMENT_AGE' }),
    client.getBlock({ blockNumber: commit.blockNumber }),
  ]);
  const mintBalance = await client.readContract({ address: feeToken, abi: erc20Abi, functionName: 'balanceOf', args: [owner.address] });
  if (mintBalance < registrationFee) await write('mintMockUsdc', feeToken, tokenAbi, 'mint', [owner.address, registrationFee - mintBalance]);
  await write('approveRegistrar', feeToken, erc20Abi, 'approve', [registrar, registrationFee]);
  let current = (await client.getBlock()).timestamp;
  while (current < committed.timestamp + minAge) {
    await delay(5000);
    current = (await client.getBlock()).timestamp;
  }
  assert.ok(current < committed.timestamp + maxAge, 'ENS commitment expired');
}
await write('registerName', registrar, registrarAbi, 'register', [...commitArgs.slice(0, -1), feeToken, zeroHash]);
const tokenId = await client.readContract({ address: ensRegistry, abi: ensRegistryAbi, functionName: 'findTokenId', args: [label] });
const ensOwner = await client.readContract({ address: ensRegistry, abi: ensRegistryAbi, functionName: 'ownerOf', args: [tokenId] });
assert.equal(ensOwner.toLowerCase(), owner.address.toLowerCase());
const dnsName = toHex(packetToBytes(name));
const records = {
  'agent-endpoint[mcp]': mcpUrl, 'agent-endpoint[web]': service, [registryRecordKey(registration)]: '1',
  'agent-context': 'Q-Squad · signed post-quantum analyses and a governed treasury on Sepolia',
  'q-squad.keys': JSON.stringify([cfg.trustedFingerprint, cfg.trustedPqFingerprint]),
};
const setters = [encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dnsName, 60n, treasury] }),
  ...Object.entries(records).map(([key, value]) => encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dnsName, key, value] }))];
const allRootRoles = BigInt(`0x${'1'.repeat(64)}`);
const initialization = encodeFunctionData({ abi: resolverAbi, functionName: 'initialize',
  args: [[{ account: owner.address, roleBitmap: allRootRoles }], setters] });
const salt = BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }],
  [keccak256(toHex('OwnedResolver')), owner.address, 0n])));
const resolverReceipt = await write('deployResolver', ensFactory, ensFactoryAbi, 'deployProxy', [resolverImplementation, salt, initialization]);
const deployed = parseEventLogs({ abi: ensFactoryAbi, logs: resolverReceipt.logs, eventName: 'ProxyDeployed' })
  .find(log => log.address.toLowerCase() === ensFactory.toLowerCase());
assert.ok(deployed && deployed.args.implementation.toLowerCase() === resolverImplementation.toLowerCase());
const resolver = deployed.args.proxyAddress;
await write('publishEns', ensRegistry, ensRegistryAbi, 'setResolver', [tokenId, resolver]);
const resolved = await resolveAgent(name, { client, registration });
assert.equal(resolved.resolver.toLowerCase(), resolver.toLowerCase());
assert.equal(resolved.identity.status, 'pass');
assert.equal(resolved.paymentAddress.toLowerCase(), treasury.toLowerCase());

if (rotate) {
  for (const [role, account] of [['Recovery', recovery], ['Broadcaster', broadcaster], ['Agent', agent]]) {
    await transact(`fund${role}`, () => wallet.sendTransaction({ to: account.address, value: parseEther('0.00001') }));
  }
  const recoveryWallet = signer(recovery), broadcasterWallet = signer(broadcaster), agentWallet = signer(agent);
  await transact('unauthorizedRequest', () => agentWallet.writeContract({
    address: treasury, abi: basicAccountAbi, functionName: 'transferOwnershipRequest', gas: 250_000n,
  }), 'reverted');
  const ownable = new SecureOwnable(client, recoveryWallet, treasury, sepolia);
  const proposal = await transact('requestRotation', async () => (await ownable.transferOwnershipRequest({ from: recovery.address })).hash);
  const readAccount = (functionName, blockNumber) => client.readContract({ address: treasury, abi: basicAccountAbi,
    functionName, blockNumber, account: owner.address });
  await transact('approveRotation', async () => {
    const [pending] = await readAccount('getPendingTransactions', proposal.blockNumber);
    assert.ok(pending !== undefined, 'Bloxchain rotation request is missing');
    const ownerClient = new SecureOwnable(client, wallet, treasury, sepolia);
    const selector = toFunctionSelector(basicAccountAbi.find(item => item.name === 'transferOwnershipApprovalWithMetaTx'));
    const params = await ownerClient.createMetaTxParams(treasury, selector, TxAction.SIGN_META_APPROVE, 3600n, 0n, owner.address);
    const meta = new MetaTransactionSigner(client, wallet, treasury, sepolia);
    const signed = await meta.signMetaTransactionWithWallet(await meta.createUnsignedMetaTransactionForExisting(BigInt(pending), params));
    return (await new SecureOwnable(client, broadcasterWallet, treasury, sepolia)
      .transferOwnershipApprovalWithMetaTx(signed, { from: broadcaster.address })).hash;
  });
  assert.equal((await readAccount('owner')).toLowerCase(), recovery.address.toLowerCase());
}

const evidence = { name, registration, treasury, resolver, transactionReceipts: state.receipts,
  registrations: { [name]: registration }, treasuries: { [name]: [treasury] } };
await writeFile(`${dir}/sepolia-evidence.json`, JSON.stringify(evidence, null, 2), { mode: 0o600 });
console.log(JSON.stringify(evidence, null, 2));
