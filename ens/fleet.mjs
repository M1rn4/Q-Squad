import { decodeFunctionResult, encodeAbiParameters, encodeFunctionData, getAddress, isAddress, keccak256, parseAbi, toHex, zeroAddress } from 'viem';
import { namehash, packetToBytes } from 'viem/ens';
import { normalizeName } from './index.mjs';
import { registryRecordKey } from './identity.mjs';
import { encodePaymentPreference, paymentCoinType, PAYMENT_PREFERENCE_KEY } from './payments.mjs';

export const FLEET_KEY = 'q-squad.fleet';
export const TARGET_TYPES = ['web', 'repo', 'wallet', 'agent', 'backup'];
const LABEL = /^[a-z][a-z0-9-]{0,31}$/, AGENT_ID = /^(0|[1-9][0-9]{0,77})$/;

export function encodeFleet(specialists) {
  const text = JSON.stringify({ v: 1, specialists: specialists.map(({ label, agentId, handles }) => ({ label, agentId: String(agentId), handles })) });
  if (parseFleet(text).status !== 'observed') throw new Error('invalid_fleet');
  return text;
}

export function parseFleet(text) {
  if (!text) return { status: 'absent', recordKey: FLEET_KEY, specialists: [] };
  const malformed = { status: 'malformed', recordKey: FLEET_KEY, specialists: [] };
  if (typeof text !== 'string' || text.length > 2048) return malformed;
  let value;
  try { value = JSON.parse(text); } catch { return malformed; }
  const list = value?.specialists;
  if (value?.v !== 1 || !Array.isArray(list) || list.length < 1 || list.length > 8) return malformed;
  const labels = new Set(), claimed = new Set(), specialists = [];
  for (const entry of list) {
    const { label, agentId, handles } = entry ?? {};
    if (typeof label !== 'string' || !LABEL.test(label) || labels.has(label) || typeof agentId !== 'string' || !AGENT_ID.test(agentId) ||
      !Array.isArray(handles) || !handles.length || handles.some(type => !TARGET_TYPES.includes(type) || claimed.has(type))) return malformed;
    labels.add(label); handles.forEach(type => claimed.add(type));
    specialists.push({ label, agentId, handles: [...handles] });
  }
  return { status: 'observed', recordKey: FLEET_KEY, specialists };
}

export const specialistName = (label, parent) => normalizeName(`${label}.${parent}`);

export function selectSpecialist(fleet, type, parent) {
  if (!fleet || fleet.status === 'absent') return null;
  if (fleet.status !== 'observed') throw new Error('fleet_unreadable');
  const entry = fleet.specialists.find(specialist => specialist.handles.includes(type));
  return entry ? { ...entry, name: specialistName(entry.label, parent) } : null;
}

export const specialistEndpoint = (mcpUrl, label) => `${mcpUrl.replace(/\/$/, '')}/${label}`;

export const ENSV2_SEPOLIA = {
  chainId: 11155111,
  rootRegistry: '0xb458d6a3a77919449d03e7a6903c26827c1ec43f',
  ethRegistry: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4',
  userRegistryImpl: '0x0822d199699f0a9d378617817a1439663234a126',
  permissionedResolverImpl: '0x115eb53f0c60696633855f90b138178fb40b2b2c',
  factory: '0xda70306c98e97ece36f997a21368e53298572991',
  universalHelper: '0xd453e5bdb62cc3bea84341b1e306319c8ffd7dfe',
  identityRegistry: '0x8004A818BFB912233c491871b3d84c89A494BD9e',
};

const admin = role => role << 128n;
export const REGISTRY_ROLES = { registrar: 1n, setParent: 1n << 8n, unregister: 1n << 12n, renew: 1n << 16n, setSubregistry: 1n << 20n, setResolver: 1n << 24n };
const FLEET_ROOT_ROLES = [REGISTRY_ROLES.registrar, REGISTRY_ROLES.setParent, REGISTRY_ROLES.unregister, REGISTRY_ROLES.renew]
  .reduce((bitmap, role) => bitmap | role | admin(role), 0n);
const SPECIALIST_ROLES = REGISTRY_ROLES.setResolver | REGISTRY_ROLES.unregister | REGISTRY_ROLES.renew;
const ALL_RESOLVER_ROLES = BigInt(`0x${'1'.repeat(64)}`);

export const registryAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants)',
  'function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)',
  'function unregister(uint256 anyId)',
  'function findTokenId(string label) view returns (uint256)',
  'function findOwner(string label) view returns (address)',
  'function findExpiry(string label) view returns (uint64)',
  'function getSubregistry(string label) view returns (address)',
  'function getResolver(string label) view returns (address)',
  'function getParent() view returns (address parent, string label)',
  'function setParent(address parent, string label)',
  'function setSubregistry(uint256 anyId, address registry)',
  'function hasRoles(uint256 anyId, uint256 roleBitmap, address account) view returns (bool)',
]);
export const helperAbi = parseAbi([
  'function findCanonicalRegistry(bytes name) view returns (address)',
  'function findCanonicalName(address registry) view returns (bytes)',
]);
export const factoryAbi = parseAbi([
  'function deployProxy(address implementation, uint256 salt, bytes data) returns (address)',
  'function verifyContract(address proxy) view returns (address)',
  'event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)',
]);
export const fleetResolverAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)',
  'function setText(bytes name, string key, string value)',
  'function setData(bytes name, string key, bytes value)',
  'function setAddress(bytes name, uint256 coinType, bytes addressBytes)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function decodeSetter(bytes setter) pure returns (bytes arg, uint256 resource, uint256 roleBitmap)',
  'function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)',
  'error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)',
]);
export const agentRegistryAbi = parseAbi([
  'function register() returns (uint256 agentId)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function tokenURI(uint256 agentId) view returns (string)',
  'function ownerOf(uint256 agentId) view returns (address)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
]);
const universalAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes result, address resolver)']);
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);

const dns = name => toHex(packetToBytes(normalizeName(name)));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const salt = (name, kind) => BigInt(keccak256(toHex(`q-squad-fleet:1:${name}:${kind}`)));
const setter = (functionName, args) => encodeFunctionData({ abi: fleetResolverAbi, functionName, args });

export function specialistRegistrationUri({ name, title, description, mcpUrl, registration }) {
  const metadata = { type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name: title, description,
    services: [{ name: 'ENS', endpoint: normalizeName(name) }, { name: 'MCP', endpoint: mcpUrl }], active: true,
    registrations: [{ agentId: Number(registration.agentId), agentRegistry: `eip155:${registration.chainId}:${registration.registry}` }] };
  return `data:application/json;base64,${Buffer.from(JSON.stringify(metadata)).toString('base64')}`;
}

export function specialistRecords({ name, specialist, shared }) {
  const records = [
    ['setText', 'agent-context', specialist.context],
    ['setText', 'agent-endpoint[mcp]', specialistEndpoint(shared.mcpUrl, specialist.label)],
    ['setText', 'q-squad.keys', JSON.stringify(shared.keyFingerprints)],
    ['setData', PAYMENT_PREFERENCE_KEY, encodePaymentPreference([{ chainId: shared.payment.chainId, asset: shared.payment.asset }])],
  ].map(([functionName, key, value]) => setter(functionName, [dns(name), key, value]));
  records.push(setter('setAddress', [dns(name), paymentCoinType(shared.payment.chainId), shared.payment.payTo]));
  if (specialist.consent) {
    const { chainId, expiresAt, signature } = specialist.consent, wallet = getAddress(specialist.wallet);
    records.push(setter('setData', [dns(name), `accounts[${chainId}]`, encodeAbiParameters([{ type: 'address' }], [wallet])]),
      setter('setData', [dns(name), `accounts[${chainId}][${wallet.toLowerCase()}]`, encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], [BigInt(expiresAt), signature])]));
  }
  return records;
}

async function readText(client, name, key) {
  const normalized = normalizeName(name);
  const call = encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(normalized), key] });
  const [result] = await client.readContract({ address: client.chain.contracts.ensUniversalResolver.address, abi: universalAbi, functionName: 'resolve', args: [dns(normalized), call] });
  return decodeFunctionResult({ abi: textAbi, functionName: 'text', data: result });
}

export async function nextFleetStep({ client, deployment = ENSV2_SEPOLIA, spec, progress = {} }) {
  const fail = code => { throw new Error(code); };
  if (await client.getChainId() !== deployment.chainId) fail('fleet_chain_mismatch');
  const parent = normalizeName(spec.parent), labels = parent.split('.');
  if (labels.length !== 2 || labels[1] !== 'eth') fail('fleet_parent_must_be_second_level');
  const [parentLabel] = labels, owner = getAddress(spec.owner);
  if (!spec.specialists.length || spec.specialists.length > 8 || spec.specialists.some(s => !LABEL.test(s.label) || !isAddress(s.wallet))) fail('fleet_spec_invalid');
  const eth = { address: deployment.ethRegistry, abi: registryAbi };
  const step = (id, to, data, extra = {}) => ({ id, to, data, value: 0n, signer: { kind: 'owner', address: owner }, ...extra });
  const implementationOf = proxy => client.readContract({ address: deployment.factory, abi: factoryAbi, functionName: 'verifyContract', args: [proxy] });
  const proxy = async (id, implementation, initialization, result) => {
    const args = [implementation, salt(parent, id), initialization];
    const { result: address } = await client.simulateContract({ account: owner, address: deployment.factory, abi: factoryAbi, functionName: 'deployProxy', args });
    return step(`deploy:${id}`, deployment.factory, encodeFunctionData({ abi: factoryAbi, functionName: 'deployProxy', args }), { result: { ...result, address } });
  };

  if (!same(await client.readContract({ ...eth, functionName: 'findOwner', args: [parentLabel] }), owner)) fail('fleet_parent_owner_changed');
  const parentResolver = await client.readContract({ ...eth, functionName: 'getResolver', args: [parentLabel] });
  if (same(parentResolver, zeroAddress)) fail('fleet_parent_has_no_resolver');

  let registry = await client.readContract({ ...eth, functionName: 'getSubregistry', args: [parentLabel] });
  if (same(registry, zeroAddress)) {
    if (!progress.registry) {
      return proxy('registry', deployment.userRegistryImpl,
        encodeFunctionData({ abi: registryAbi, functionName: 'initialize', args: [[{ account: owner, roleBitmap: FLEET_ROOT_ROLES }]] }), { kind: 'registry' });
    }
    const tokenId = await client.readContract({ ...eth, functionName: 'findTokenId', args: [parentLabel] });
    return step('mount', deployment.ethRegistry, encodeFunctionData({ abi: registryAbi, functionName: 'setSubregistry', args: [tokenId, progress.registry] }));
  }
  if (!same(await implementationOf(registry), deployment.userRegistryImpl)) fail('fleet_registry_implementation');
  const sub = { address: registry, abi: registryAbi };
  const [back, backLabel] = await client.readContract({ ...sub, functionName: 'getParent' });
  if (same(back, zeroAddress)) return step('link-parent', registry, encodeFunctionData({ abi: registryAbi, functionName: 'setParent', args: [deployment.ethRegistry, parentLabel] }));
  if (!same(back, deployment.ethRegistry) || backLabel !== parentLabel) fail('fleet_parent_pointer_mismatch');
  const canonical = await client.readContract({ address: deployment.universalHelper, abi: helperAbi, functionName: 'findCanonicalRegistry', args: [dns(parent)] });
  if (!same(canonical, registry)) fail('fleet_not_canonical');
  const expiry = await client.readContract({ ...eth, functionName: 'findExpiry', args: [parentLabel] });

  const fleet = [];
  for (const specialist of spec.specialists) {
    const name = specialistName(specialist.label, parent), saved = progress.specialists?.[specialist.label] ?? {};
    const wallet = getAddress(specialist.wallet);
    let resolver = await client.readContract({ ...sub, functionName: 'getResolver', args: [specialist.label] });
    const registered = !same(await client.readContract({ ...sub, functionName: 'findOwner', args: [specialist.label] }), zeroAddress);
    if (!registered) {
      resolver = saved.resolver;
      if (!resolver) {
        return proxy(`resolver:${specialist.label}`, deployment.permissionedResolverImpl, encodeFunctionData({ abi: fleetResolverAbi, functionName: 'initialize',
          args: [[{ account: owner, roleBitmap: ALL_RESOLVER_ROLES }], specialistRecords({ name, specialist, shared: spec.shared })] }), { kind: 'resolver', label: specialist.label });
      }
      return step(`register:${specialist.label}`, registry, encodeFunctionData({ abi: registryAbi, functionName: 'register',
        args: [specialist.label, owner, zeroAddress, resolver, SPECIALIST_ROLES, expiry] }));
    }
    if (same(resolver, zeroAddress) || !same(await implementationOf(resolver), deployment.permissionedResolverImpl)) fail('fleet_specialist_resolver');

    let agentId = saved.agentId;
    if (!agentId) {
      const listed = parseFleet(await readText(client, parent, FLEET_KEY)).specialists.find(entry => entry.label === specialist.label);
      if (listed && (await readText(client, name, registryRecordKey({ chainId: deployment.chainId, registry: deployment.identityRegistry, agentId: listed.agentId })))) agentId = listed.agentId;
    }
    const asSpecialist = (id, data, result) => ({ id, to: deployment.identityRegistry, value: 0n, data, signer: { kind: 'specialist', label: specialist.label, address: wallet }, ...(result ? { result } : {}) });
    if (!agentId) return asSpecialist(`agent:${specialist.label}`, encodeFunctionData({ abi: agentRegistryAbi, functionName: 'register', args: [] }), { kind: 'agent', label: specialist.label, wallet });
    const identity = { address: deployment.identityRegistry, abi: agentRegistryAbi };
    if (!same(await client.readContract({ ...identity, functionName: 'ownerOf', args: [BigInt(agentId)] }), wallet)) fail('fleet_agent_owner_changed');
    const uri = specialistRegistrationUri({ name, title: specialist.title, description: specialist.description, mcpUrl: specialistEndpoint(spec.shared.mcpUrl, specialist.label),
      registration: { chainId: deployment.chainId, registry: deployment.identityRegistry, agentId } });
    if (await client.readContract({ ...identity, functionName: 'tokenURI', args: [BigInt(agentId)] }) !== uri) {
      return asSpecialist(`metadata:${specialist.label}`, encodeFunctionData({ abi: agentRegistryAbi, functionName: 'setAgentURI', args: [BigInt(agentId), uri] }));
    }
    const backlink = registryRecordKey({ chainId: deployment.chainId, registry: deployment.identityRegistry, agentId });
    if (!(await readText(client, name, backlink))) {
      return step(`backlink:${specialist.label}`, resolver, setter('setText', [dns(name), backlink, '1']));
    }

    if (specialist.writes) {
      const grant = setter('setText', [dns(name), specialist.writes, '']);
      const [, resource, roleBitmap] = await client.readContract({ address: resolver, abi: fleetResolverAbi, functionName: 'decodeSetter', args: [grant] });
      if (!(await client.readContract({ address: resolver, abi: fleetResolverAbi, functionName: 'hasRoles', args: [resource, roleBitmap, wallet] }))) {
        return step(`grant:${specialist.label}`, resolver, setter('grantSetterRoles', [grant, wallet]));
      }
    }
    fleet.push({ label: specialist.label, agentId: String(agentId), handles: specialist.handles, name, resolver: getAddress(resolver), wallet, writes: specialist.writes ?? null });
  }

  const record = encodeFleet(fleet);
  if (await readText(client, parent, FLEET_KEY) !== record) {
    return step('publish-fleet', parentResolver, setter('setText', [dns(parent), FLEET_KEY, record]));
  }
  return { done: { parent, registry: getAddress(registry), parentResolver: getAddress(parentResolver), specialists: fleet } };
}

export function applyFleetReceipt(progress, step, receipt, { parseEventLogs }) {
  if (receipt.status !== 'success') throw new Error('fleet_step_reverted');
  const next = structuredClone(progress), result = step.result;
  if (!result) return next;
  if (result.kind === 'agent') {
    const ids = parseEventLogs({ abi: agentRegistryAbi, logs: receipt.logs, eventName: 'Registered' })
      .filter(log => same(log.args.owner, result.wallet)).map(log => log.args.agentId.toString());
    if (ids.length !== 1) throw new Error('fleet_registration_receipt_invalid');
    ((next.specialists ??= {})[result.label] ??= {}).agentId = ids[0];
    return next;
  }
  const deployed = parseEventLogs({ abi: factoryAbi, logs: receipt.logs, eventName: 'ProxyDeployed' }).map(log => log.args.proxyAddress);
  if (deployed.length !== 1 || !same(deployed[0], result.address)) throw new Error('fleet_proxy_receipt_invalid');
  if (result.kind === 'registry') next.registry = getAddress(deployed[0]);
  else ((next.specialists ??= {})[result.label] ??= {}).resolver = getAddress(deployed[0]);
  return next;
}

export async function pruneSpecialistStep({ client, deployment = ENSV2_SEPOLIA, parent, owner, label }) {
  const parentLabel = normalizeName(parent).split('.')[0];
  const registry = await client.readContract({ address: deployment.ethRegistry, abi: registryAbi, functionName: 'getSubregistry', args: [parentLabel] });
  if (same(registry, zeroAddress)) throw new Error('fleet_not_provisioned');
  if (same(await client.readContract({ address: registry, abi: registryAbi, functionName: 'findOwner', args: [label] }), zeroAddress)) return { done: true };
  const tokenId = await client.readContract({ address: registry, abi: registryAbi, functionName: 'findTokenId', args: [label] });
  return { id: `prune:${label}`, to: registry, value: 0n, signer: { kind: 'owner', address: getAddress(owner) },
    data: encodeFunctionData({ abi: registryAbi, functionName: 'unregister', args: [tokenId] }) };
}
