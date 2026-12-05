import { readFile, writeFile, rename } from 'node:fs/promises';

async function post(baseUrl, path, body) {
  const url = new URL(baseUrl);
  if (url.username || url.password || !['http:', 'https:'].includes(url.protocol) || (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('https_service_required');
  const response = await fetch(new URL(path, baseUrl), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10_000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'connection_failed');
  return result;
}

export async function beginConnection(baseUrl, name = 'q-squad MCP') {
  const url = new URL(baseUrl);
  if (url.username || url.password || !['http:', 'https:'].includes(url.protocol) || (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('https_service_required');
  const result = await post(baseUrl, '/auth/device/start', { name });
  const verificationUrl = new URL('/connect', baseUrl);
  verificationUrl.searchParams.set('code', result.userCode);
  return { ...result, verificationUrl: verificationUrl.href };
}

export const pollConnection = (baseUrl, deviceCode) => post(baseUrl, '/auth/device/token', { deviceCode });

export async function connectClient(file = 'client.json', { notify = console.log, name } = {}) {
  const config = JSON.parse(await readFile(file, 'utf8'));
  const pending = await beginConnection(config.baseUrl, name);
  notify(`Sign in and approve this connection:\n${pending.verificationUrl}\nConnection code: ${pending.userCode}`);
  while (Date.now() < pending.expiresAt) {
    const result = await pollConnection(config.baseUrl, pending.deviceCode);
    if (result.status === 'approved') {
      if (!/^pqa_[A-Za-z0-9_-]{43}$/.test(result.token ?? '') || !/^[0-9a-f-]{36}$/.test(result.user?.id ?? '')) throw new Error('invalid_connection_response');
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify({ ...config, apiToken: result.token, accountId: result.user.id }, null, 2), { mode: 0o600, flag: 'wx' });
      await rename(temporary, file);
      notify(`Connected to account ${result.user.id}. Analyses from this client will appear in My analyses.`);
      return { connected: true, user: result.user, expiresAt: result.expiresAt };
    }
    await new Promise(resolve => setTimeout(resolve, pending.interval * 1000));
  }
  throw new Error('connection_code_expired');
}
