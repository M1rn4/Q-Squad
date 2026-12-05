import { spawnSync } from 'node:child_process';

const SERVICE = 'q-squad';
const LABEL = 'Q-Squad buyer wallet';
const ACCOUNT = /^0x[0-9a-f]{40}$/;
const SECRET = /^[0-9a-f]{64}$/;

const run = (command, args, input) => spawnSync(command, args, { input, encoding: 'utf8', timeout: 60_000, stdio: ['pipe', 'pipe', 'ignore'] });
const found = result => result.status === 0 && SECRET.test(result.stdout.trim()) ? result.stdout.trim() : undefined;

const stores = {
  darwin: {
    label: 'the macOS Keychain (item "q-squad")',
    read: account => found(run('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'])),
    write: (account, secret) => run('/usr/bin/security', ['-i'], `add-generic-password -U -s ${SERVICE} -a ${account} -l "${LABEL}" -w ${secret}\n`),
    remove: account => run('/usr/bin/security', ['delete-generic-password', '-s', SERVICE, '-a', account]),
  },
  linux: {
    label: 'the Secret Service keyring (item "q-squad")',
    read: account => found(run('secret-tool', ['lookup', 'service', SERVICE, 'account', account])),
    write: (account, secret) => run('secret-tool', ['store', `--label=${LABEL}`, 'service', SERVICE, 'account', account], secret),
    remove: account => run('secret-tool', ['clear', 'service', SERVICE, 'account', account]),
  },
};

export function secretStore({ platform = process.platform, env = process.env } = {}) {
  const store = env.Q_SQUAD_KEYCHAIN === 'off' ? undefined : stores[platform];
  if (!store) return undefined;
  const name = address => {
    const account = address.toLowerCase();
    if (!ACCOUNT.test(account)) throw new Error('wallet_address_invalid');
    return account;
  };
  return {
    label: store.label,
    get: address => store.read(name(address)),
    keep(address, secret) {
      if (!SECRET.test(secret)) throw new Error('wallet_secret_invalid');
      store.write(name(address), secret);
      return store.read(name(address)) === secret;
    },
    forget: address => { store.remove(name(address)); },
  };
}
