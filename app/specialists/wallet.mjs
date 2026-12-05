import { parseAbi, keccak256 } from 'viem';
import { basicAccountAbi } from '@bloxchain/sdk/abi';

const factoryAbi = parseAbi(['function isClone(address account) view returns (bool)']);
const vaultAbi = parseAbi(['function pkCommitment() view returns (bytes32)', 'function used(bytes32 key) view returns (bool)', 'function asset() view returns (address)']);

export function createWalletAnalyzer({ client, bloxchainFactory, knownVaults = [] }) {
  return async ({ address, signatureExposure }) => {
    const blockNumber = await client.getBlockNumber();
    const chainId = await client.getChainId();
    const [code, nonce, balance] = await Promise.all([
      client.getCode({ address, blockNumber }), client.getTransactionCount({ address, blockNumber }), client.getBalance({ address, blockNumber }),
    ]);
    let type = !code || code === '0x' ? 'eoa' : code.startsWith('0xef0100') ? 'eip7702' : 'contract';
    let admins = [], governance;
    if (type === 'contract' && bloxchainFactory) {
      const governed = await client.readContract({ address: bloxchainFactory, abi: factoryAbi, functionName: 'isClone', args: [address], blockNumber }).catch(() => false);
      if (governed) {
        type = 'governed';
        const read = functionName => client.readContract({ address, abi: basicAccountAbi, functionName, blockNumber });
        const [owner, recovery, broadcasters] = await Promise.all([read('owner'), read('getRecovery'), read('getBroadcasters')]);
        governance = { factory: bloxchainFactory, owner, recovery, broadcasters };
        admins = await Promise.all([...new Set([owner, recovery, ...broadcasters])].map(async admin => ({ address: admin, nonce: await client.getTransactionCount({ address: admin, blockNumber }) })));
      }
    }
    const exposed = ['eoa', 'eip7702'].includes(type) && (nonce > 0 || signatureExposure === 'ecdsa_signature_public');
    const adminExposed = admins.some(a => a.nonce > 0);
    let vaultVerified = false;
    const known = knownVaults.find(v => v.address.toLowerCase() === address.toLowerCase() && v.chainId === chainId && code && keccak256(code) === v.codehash);
    if (known) {
      const read = (functionName, args = []) => client.readContract({ address, abi: vaultAbi, functionName, args, blockNumber });
      const key = await read('pkCommitment');
      vaultVerified = !/^0x0{64}$/.test(key) && !(await read('used', [key])) && (await read('asset')).toLowerCase() === known.token.toLowerCase();
    }
    return { address, chainId, blockNumber: blockNumber.toString(), type, nonce, balanceWei: balance.toString(), admins, ...(governance ? { governance } : {}),
      checks: [
        { id: 'wallet.account.type', status: 'pass', reason: `account_${type}`, evidence: { type } },
        { id: 'wallet.key.exposed', status: exposed ? 'fail' : 'not_observed', reason: exposed ? 'public_ecdsa_signature_observed' : 'key_exposure_not_observed' },
        { id: 'contract.admin_keys.exposed', status: adminExposed ? 'fail' : 'not_observed', reason: adminExposed ? 'admin_transaction_observed' : 'admin_exposure_not_excluded' },
        { id: 'wallet.value_at_risk', status: 'pass', reason: 'native_test_balance_observed', evidence: { exposedBalanceWei: exposed || adminExposed ? balance.toString() : '0', currency: 'testnet_native', includesTokens: false } },
        { id: 'vault.pq_codehash', status: vaultVerified ? 'pass' : 'not_observed', reason: vaultVerified ? 'known_code_and_key_state_verified' : 'known_pq_vault_not_verified' },
      ],
    };
  };
}
