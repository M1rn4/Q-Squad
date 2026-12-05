import { decodeAbiParameters, getAddress, hashTypedData, recoverTypedDataAddress } from 'viem';
import { namehash } from 'viem/ens';
import { signatureAbi } from './abi.mjs';

export function accountConsent({ name, ensChainId, accountChainId, account, expiresAt }) {
  return {
    domain: { name: 'ENS Name Owned Accounts', version: '1', chainId: ensChainId },
    primaryType: 'Consent',
    types: { Consent: [
      { name: 'node', type: 'bytes32' }, { name: 'accountChainId', type: 'uint256' },
      { name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' },
    ] },
    message: { node: namehash(name), accountChainId: BigInt(accountChainId), account: getAddress(account), expiresAt: BigInt(expiresAt) },
  };
}

export function decodeAccountList(data) {
  if (!/^0x(?:[0-9a-fA-F]{64})*$/.test(data) || data.length > 2 + 64 * 16) throw new Error('invalid_accounts_record');
  const words = data.slice(2).match(/.{64}/g) ?? [];
  if (words.some(word => !/^0{24}/.test(word))) throw new Error('invalid_address_padding');
  return [...new Set(words.map(word => getAddress(`0x${word.slice(24)}`)))];
}

export async function resolveAccounts({ client, name, readData, blockNumber, now }) {
  const chainId = client.chain.id;
  const addresses = decodeAccountList(await readData(`accounts[${chainId}]`));
  return Promise.all(addresses.map(async account => {
    try {
      const proof = await readData(`accounts[${chainId}][${account.toLowerCase()}]`);
      if (proof === '0x') return { address: account, chainId, verified: false, reason: 'consent_missing' };
      const [expiresAt, signature] = decodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], proof);
      if (signature === '0x' || expiresAt <= BigInt(now) || expiresAt > BigInt(now + 2 * 365 * 86400)) {
        return { address: account, chainId, verified: false, reason: 'consent_expiry_invalid' };
      }
      const typed = accountConsent({ name, ensChainId: chainId, accountChainId: chainId, account, expiresAt });
      const code = await client.getCode({ address: account, blockNumber });
      let valid;
      if (code && code !== '0x') {
        valid = await client.readContract({ address: account, abi: signatureAbi, functionName: 'isValidSignature', args: [hashTypedData(typed), signature], blockNumber }) === '0x1626ba7e';
      } else {
        valid = (await recoverTypedDataAddress({ ...typed, signature })).toLowerCase() === account.toLowerCase();
      }
      return { address: account, chainId, verified: valid, reason: valid ? 'consent_verified' : 'consent_invalid',
        signatureExposure: code && code !== '0x' ? 'contract_validation' : 'ecdsa_signature_public', expiresAt: expiresAt.toString() };
    } catch { return { address: account, chainId, verified: false, reason: 'consent_verification_failed' }; }
  }));
}
