import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { privateKeyToAccount } from 'viem/accounts';
import { decryptKey, encryptKey } from './keystore.mjs';
import { secretStore } from './keychain.mjs';

const ENV_LABEL = 'the Q_SQUAD_WALLET_SECRET variable';
const fromEnv = () => process.env.Q_SQUAD_WALLET_SECRET || undefined;

export async function sealKey(privateKey) {
  const { address } = privateKeyToAccount(privateKey);
  const store = secretStore();
  const fresh = randomBytes(32).toString('hex');
  const unlock = store?.keep(address, fresh) ? { secret: fresh, where: store.label }
    : fromEnv() ? { secret: fromEnv(), where: ENV_LABEL } : undefined;
  if (!unlock) return { address, wallet: { privateKey }, encrypted: false };
  return { address, wallet: await encryptKey(privateKey, unlock.secret, address), encrypted: true, where: unlock.where };
}

export async function unlockWallet(wallet) {
  if (!wallet.crypto) return { privateKey: wallet.privateKey, address: privateKeyToAccount(wallet.privateKey).address, encrypted: false };
  const store = secretStore();
  const name = `0x${wallet.address}`;
  for (const [secret, where] of [[store?.get(name), store?.label], [fromEnv(), ENV_LABEL]]) {
    if (!secret) continue;
    const privateKey = await decryptKey(wallet, secret).catch(error => {
      if (error.message !== 'wallet_unlock_failed') throw error;
    });
    if (!privateKey) continue;
    const { address } = privateKeyToAccount(privateKey);
    if (address.toLowerCase() !== name) throw new Error('wallet_keystore_address_mismatch');
    return { privateKey, address, encrypted: true, where };
  }
  throw new Error('The wallet is encrypted and could not be unlocked: no matching unlock secret in the OS keychain or in Q_SQUAD_WALLET_SECRET.');
}

export const readWallet = async walletPath => unlockWallet(JSON.parse(await readFile(walletPath, 'utf8')));

export function forgetSecret(address) {
  secretStore()?.forget(address);
}

export async function protectWallet(walletPath) {
  const current = await readWallet(walletPath);
  if (current.encrypted) return { address: current.address, encrypted: true, where: current.where };
  const sealed = await sealKey(current.privateKey);
  if (!sealed.encrypted) return { address: current.address, encrypted: false };
  await unlockWallet(sealed.wallet);
  const temporary = `${walletPath}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(sealed.wallet, null, 2), { mode: 0o600, flag: 'wx' });
  await rename(temporary, walletPath);
  return { address: sealed.address, encrypted: true, where: sealed.where, upgraded: true };
}

export const protectionNote = ({ encrypted, where, upgraded }) => encrypted
  ? `Wallet key ${upgraded ? 'now ' : ''}encrypted on disk (Ethereum keystore v3) · unlock secret kept in ${where}`
  : 'Wallet key stored UNENCRYPTED in a file only this user can read: no OS keychain is available and Q_SQUAD_WALLET_SECRET is not set';
