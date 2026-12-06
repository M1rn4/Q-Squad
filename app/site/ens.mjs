import { createPublicClient, decodeFunctionResult, encodeFunctionData, fallback, http, toHex } from 'viem';
import { sepolia } from 'viem/chains';
import { namehash, normalize, packetToBytes } from 'viem/ens';
import { resolverAbi, universalAbi } from '../../ens/abi.mjs';
import { resolvePayment, selectPayee } from '../../ens/payments.mjs';

const endpoints = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co', 'https://11155111.rpc.thirdweb.com'];
let client;

export async function readPayee(input, { network, asset }) {
  client ??= createPublicClient({ chain: sepolia, ccipRead: false,
    transport: fallback(endpoints.map(url => http(url, { timeout: 8_000, retryCount: 0 }))) });
  const name = normalize(input);
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const readData = async key => {
    const [result] = await client.readContract({
      address: sepolia.contracts.ensUniversalResolver.address, abi: universalAbi, functionName: 'resolve',
      args: [toHex(packetToBytes(name)), encodeFunctionData({ abi: resolverAbi, functionName: 'data', args: [namehash(name), key] })], blockNumber,
    });
    return decodeFunctionResult({ abi: resolverAbi, functionName: 'data', data: result });
  };
  const payTo = selectPayee(await resolvePayment({ client, name, readData, blockNumber }), { network, asset });
  if (!payTo) throw new Error('ens_payee_not_published');
  return { name, payTo, block: blockNumber.toString(), chainId: sepolia.id };
}
