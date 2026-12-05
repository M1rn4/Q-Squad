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
