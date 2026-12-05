import { encodeFunctionData, toHex } from 'viem';
import { packetToBytes } from 'viem/ens';
import { normalizeName } from './index.mjs';
import { namehash } from 'viem/ens';
import { resolverAbi } from './abi.mjs';
import { registryRecordKey } from './identity.mjs';

// Produces reviewable unsigned calldata; no keys and no transaction broadcasting.
export async function prepareAgentRecords({ client, name: input, mcpUrl, keyFingerprints, registration, setterFormat = 'namehash', account }) {
  const name = normalizeName(input);
  const url = new URL(mcpUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('https_endpoint_required');
  const resolver = await client.getEnsResolver({ name });
  if (!resolver || /^0x0{40}$/.test(resolver)) throw new Error('name_has_no_resolver');
  const records = [{ key: 'agent-endpoint[mcp]', value: url.href }];
  if (registration) records.push({ key: registryRecordKey(registration), value: '1' });
  if (keyFingerprints) {
    if (!Array.isArray(keyFingerprints) || !keyFingerprints.length || keyFingerprints.some(k => !/^[0-9a-f]{64}$/.test(k))) throw new Error('invalid_fingerprints');
    records.push({ key: 'q-squad.keys', value: JSON.stringify(keyFingerprints) });
  }
  if (!['dns', 'namehash'].includes(setterFormat)) throw new Error('invalid_resolver_setter_format');
  const writeAbi = resolverAbi.filter(item => item.name !== 'setText' || item.inputs[0].type === (setterFormat === 'dns' ? 'bytes' : 'bytes32'));
  const calls = records.map(({ key, value }) => encodeFunctionData({ abi: writeAbi, functionName: 'setText', args: [setterFormat === 'dns' ? toHex(packetToBytes(name)) : namehash(name), key, value] }));
  if (account) await client.simulateContract({ address: resolver, abi: resolverAbi, functionName: 'multicall', args: [calls], account });
  return { chainId: client.chain.id, name, to: resolver, value: '0', records, setterFormat, simulated: Boolean(account),
    data: encodeFunctionData({ abi: resolverAbi, functionName: 'multicall', args: [calls] }),
    warning: 'Requires matching resolver setter ABI and roles. Not broadcast.' };
}
