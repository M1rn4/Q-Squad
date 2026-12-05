import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { canonicalize } from '../../shared/canonical.mjs';

const $ = id => document.getElementById(id);
let envelope, currentUser;
let pendingCredentials = null, reportCursor = null, historyExpanded = false;
let historyItems = [];
let authGeneration = 0;
let reviewedConnectionCode = null;
let resourceEdited = false;
$('resource').addEventListener('input', () => { resourceEdited = true; });
const readableError = code => ({ authentication_required: 'Please sign in to continue.', invalid_credentials: 'The access or recovery key is incorrect or has been replaced.', generated_credentials_required: 'Create an account to generate secure keys.', insufficient_scope: 'This connection does not have permission for this action.', too_many_attempts: 'Too many attempts. Please wait a minute.', report_not_found: 'This analysis is not available in your account.', connection_code_expired: 'This connection code has expired. Start a new connection from your client.', connection_already_approved: 'This connection has already been approved.' })[code] ?? code;
const bytes = base64 => Uint8Array.from(atob(base64), c => c.charCodeAt(0));
const encode = text => new TextEncoder().encode(text);
const actionLabels = { fix: 'Fix', review: 'Review', verify: 'Verify' };
const explorers = { 11155111: 'https://sepolia.etherscan.io', 84532: 'https://sepolia.basescan.org' };
const chainNames = { 11155111: 'Ethereum Sepolia', 84532: 'Base Sepolia' };
const backupOutcomes = {
  classical: 'Migration needed', hybrid: 'Hybrid key wrapping observed', inconclusive: 'Recipient review needed',
};
async function request(path, options) {
  const requestedFor = currentUser?.id;
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) {
    if (response.status === 401 && body.error === 'authentication_required' && currentUser?.id === requestedFor && currentUser) showSignedOut();
    const error = new Error(readableError(body.error ?? `HTTP ${response.status}`)); error.status = response.status; throw error;
  }
  return body;
}
function showRecommendations(items) {
  const list = $('recommendation-list');
  list.replaceChildren();
  $('recommendation-copy-status').textContent = '';
  $('copy-recommendations').hidden = !items?.length;
  $('recommendations-empty').textContent = items?.length ? '' : items
    ? 'This scan has no actionable recommendations from the checks performed.'
    : 'Run a new scan to generate recommendations for this resource.';
  for (const item of items ?? []) {
    const card = document.createElement('article');
    card.className = 'recommendation';
    card.dataset.priority = item.priority;
    const label = document.createElement('p');
    label.className = 'recommendation-label';
    label.textContent = `${actionLabels[item.kind]} · ${item.priority} priority`;
    const title = document.createElement('h4'); title.textContent = item.title;
    const target = document.createElement('p'); target.className = 'recommendation-target'; target.textContent = item.target.value;
    const details = document.createElement('dl');
    for (const [name, value] of [['Finding', item.finding], ['Action', item.action], ['Recheck', item.verification]]) {
      const term = document.createElement('dt'); term.textContent = name;
      const description = document.createElement('dd'); description.textContent = value;
      details.append(term, description);
    }
    card.append(label, title, target, details);
    list.append(card);
  }
}
$('copy-recommendations').onclick = async () => {
  const items = envelope?.report.recommendations;
  if (!items?.length) return;
  const steps = items.map(item => [
    `## ${item.title}`, `${actionLabels[item.kind]} · ${item.priority} priority`,
    `- **Target** ${item.target.value}`, `- **Check** ${item.checkId}`, `- **Finding** ${item.finding}`,
    `- **Action** ${item.action}`, `- **Recheck** ${item.verification}`,
  ].join('\n')).join('\n\n');
  try {
    await navigator.clipboard.writeText(steps);
    $('recommendation-copy-status').textContent = 'Remediation steps copied.';
  } catch {
    $('recommendation-copy-status').textContent = 'Clipboard unavailable. Download the signed JSON for the same steps.';
  }
};
function showReport(value) {
  if (!currentUser || value.report.accountId !== currentUser.id) throw new Error('This analysis belongs to another account.');
  envelope = value;
  $('results').hidden = false;
  $('verification').textContent = '';
  $('report').textContent = JSON.stringify(value.report, null, 2);
  showRecommendations(value.report.recommendations);
  const payment = value.report.payment;
  const paid = ['eip155:84532', 'eip155:31337'].includes(payment?.network) && /^0x[0-9a-f]{64}$/i.test(payment.transaction);
  const baseSepolia = paid && payment.network === 'eip155:84532';
  $('payment-receipt').hidden = !paid;
  $('payment-transaction').hidden = !baseSepolia;
  if (paid) {
    const denomination = baseSepolia ? 'test USDC · Base Sepolia' : 'TEST · Local Anvil';
    const transaction = baseSepolia ? '' : ` · Settlement ${payment.transaction}`;
    $('payment-details').textContent = `${Number(payment.amount) / 1e6} ${denomination}${transaction}`;
  }
  if (baseSepolia) {
    $('payment-transaction').href = `https://sepolia.basescan.org/tx/${payment.transaction}`;
  } else $('payment-transaction').removeAttribute('href');
  const backup = value.report.backup;
  $('backup-panel').hidden = !backup;
  $('backup-details').replaceChildren();
  if (backup) {
    for (const [label, text] of [
      ['Result', backupOutcomes[backup.wrapping]], ['File', backup.file],
      ['File-key protection', backup.wrapping === 'hybrid' ? 'ML-KEM-768 + X25519' : backup.stanzaTypes.join(', ')],
      ['File SHA-256', backup.sha256],
    ]) {
      const term = document.createElement('dt'); term.textContent = label;
      const detail = document.createElement('dd'); detail.textContent = text;
      $('backup-details').append(term, detail);
    }
  }
  const specialist = value.report.specialist;
  $('specialist-panel').hidden = !specialist;
  $('specialist-details').replaceChildren();
  if (specialist) {
    for (const [label, text] of [
      ['ENS name', specialist.name], ['ERC-8004 agent ID', specialist.agentId],
      ['Identity registry', specialist.registry], ['ENS block', specialist.ensBlock],
      ['Paid at', specialist.payment ? `${specialist.treasury.address} · from ENS payment records` : null],
      ['ParticleCS treasury', specialist.treasury.address], ['Treasury chain', chainNames[specialist.treasury.chainId] ?? 'Ethereum Sepolia'],
      ['Verified factory', specialist.treasury.factory], ['Owner role', specialist.treasury.owner],
      ['Recovery role', specialist.treasury.recovery], ['Treasury block', specialist.treasury.block],
    ].filter(([, text]) => text)) {
      const term = document.createElement('dt'); term.textContent = label;
      const detail = document.createElement('dd'); detail.textContent = text;
      $('specialist-details').append(term, detail);
    }
  }
  $('checks').replaceChildren();
  for (const check of value.report.checks) {
    if (value.report.resource.type === 'web' && !check.id.startsWith('web.')) continue;
    const row = document.createElement('tr');
    const evidence = check.id === 'web.tls.hybrid_kex' && check.evidence?.group
      ? `Negotiated ${check.evidence.group}` : check.reason;
    for (const text of [check.id, check.status, evidence]) {
      const cell = document.createElement('td'); cell.textContent = text;
      if (text === check.status) cell.dataset.state = text;
      row.append(cell);
    }
    $('checks').append(row);
  }
  $('metrics').replaceChildren();
  const repository = value.report.repository;
  $('repository-panel').hidden = !repository;
  $('repository-details').replaceChildren();
  if (repository) {
    for (const [label, text] of [
      ...(repository.url ? [['Repository', repository.url]] : []),
      ['Git commit', repository.commit], ['Sampled file', repository.path], ['Source SHA-256', repository.sourceSha256], ['VM session', repository.sessionId],
      ['Build', `${repository.compileStatus} · exit ${repository.exitCode}`], ['Compiler', repository.runtime],
      ['Bytecode SHA-256', repository.artifactSha256], ['Inbound', repository.inboundEnabled ? 'Enabled' : 'Disabled'],
      ['Outbound', repository.outboundEnabled ? 'Enabled' : 'Disabled'],
      ['Egress probe', `${repository.egressProbe.destination} · ${repository.egressProbe.result}`],
      ['Final VM state', repository.terminalState],
    ]) {
      const term = document.createElement('dt'); term.textContent = label;
      const detail = document.createElement('dd'); detail.textContent = text ?? 'Not observed';
      $('repository-details').append(term, detail);
    }
  }
  const identity = value.report.agent?.identity;
  $('identity-panel').hidden = identity?.status !== 'pass';
  $('identity-details').replaceChildren();
  if (identity?.status === 'pass') {
    for (const [label, text] of [['ENS name', value.report.agent.name], ['Agent ID', identity.agentId], ['Registry', identity.registry], ['Identity owner', identity.owner],
      ['Agent payment wallet', /^0x0{40}$/.test(identity.agentWallet ?? '') ? 'Not configured' : identity.agentWallet],
      ['Metadata SHA-256', identity.metadataSha256]]) {
      const term = document.createElement('dt'); term.textContent = label;
      const detail = document.createElement('dd'); detail.textContent = text ?? 'Not observed';
      $('identity-details').append(term, detail);
    }
  }
  const treasuries = value.report.wallets?.filter(wallet => wallet.governance) ?? [];
  $('treasury-panel').hidden = treasuries.length === 0;
  $('treasury-details').replaceChildren();
  for (const { address, chainId, blockNumber, governance } of treasuries) {
    const details = document.createElement('dl'); details.className = 'identity-details';
    for (const [label, text] of [['Account', address], ['Factory', governance.factory], ['Owner', governance.owner],
      ['Recovery', governance.recovery], ['Broadcasters', governance.broadcasters.join(', ')], ['Block', blockNumber]]) {
      const term = document.createElement('dt'); term.textContent = label;
      const detail = document.createElement('dd'); detail.textContent = text;
      if (label === 'Account' && explorers[chainId] && /^0x[0-9a-f]{40}$/i.test(address)) {
        const link = document.createElement('a'); link.href = `${explorers[chainId]}/address/${address}`;
        link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = address; detail.replaceChildren(link);
      }
      details.append(term, detail);
    }
    $('treasury-details').append(details);
  }
  const balances = value.report.wallets?.map(wallet => {
    const check = wallet.checks.find(item => item.id === 'wallet.value_at_risk');
    const amount = check?.evidence?.exposedBalanceWei;
    return check?.status === 'pass' && typeof amount === 'string' && /^\d+$/.test(amount) ? amount : null;
  });
  const exposed = balances?.length && balances.every(amount => amount !== null) ? balances.reduce((sum, amount) => sum + BigInt(amount), 0n) : undefined;
  const metrics = backup ? [] : repository ? [['Build', repository.compileStatus], ['Egress probe', repository.egressProbe.result], ['VM', repository.terminalState]] :
    [['ENS identity', value.report.agent?.identity.status ?? '—'], ['Endpoint level', value.report.levels.endpoints ?? '—'], ['Treasury level', value.report.levels.treasury ?? '—']];
  for (const [label, number] of metrics) {
    const card = document.createElement('div'); card.className = 'metric';
    const strong = document.createElement('strong'); strong.textContent = number;
    const span = document.createElement('span'); span.textContent = label;
    card.append(strong, span); $('metrics').append(card);
  }
  $('status').textContent = `Analysis ${value.report.id}${exposed !== undefined ? ` · Observed exposed native balance: ${Number(exposed) / 1e18} test ETH (tokens excluded).` : ''}`;
  $('download').href = `/r/${value.report.id}.json`;
  history.replaceState(null, '', `/r/${value.report.id}`);
}
async function run(action) {
  const buttons = [...document.querySelectorAll('#workspace button')];
  const disabled = buttons.map(button => button.disabled);
  buttons.forEach(b => { b.disabled = true; });
  $('status').textContent = 'Processing evidence…';
  try { await action(); } catch (error) { $('status').textContent = `Could not complete: ${error.message}`; }
  finally {
    buttons.forEach((button, index) => { button.disabled = disabled[index]; });
  }
}
$('scan-form').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => { showReport(await request('/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resource: $('resource').value }) })); await loadHistory(); });
});
$('verify').onclick = () => run(async () => {
  if (!envelope) throw new Error('Analyze a resource first');
  const pem = envelope.publicKey.replace(/-----(?:BEGIN|END) PUBLIC KEY-----|\s/g, '');
  const der = bytes(pem);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', der))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (digest !== $('trusted-key').value.trim()) throw new Error('Key fingerprint mismatch');
  if (envelope.mode !== 'local' || envelope.signature.algorithm !== 'Ed25519' || envelope.pqSignature?.algorithm !== 'SLH-DSA-SHA2-128s') throw new Error('Unsupported format');
  const key = await crypto.subtle.importKey('spki', der, 'Ed25519', false, ['verify']);
  const message = encode(canonicalize(envelope.report));
  if (!await crypto.subtle.verify('Ed25519', key, bytes(envelope.signature.value), message)) throw new Error('Invalid Ed25519 signature');
  if (!await crypto.subtle.verify('Ed25519', key, bytes(envelope.pqKeyBinding), encode(`Q-Squad SLH-DSA key v1:${envelope.pqPublicKey}`))) throw new Error('Invalid post-quantum key binding');
  const pqDigest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(envelope.pqPublicKey)))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (pqDigest !== $('trusted-pq-key').value.trim()) throw new Error('Post-quantum key fingerprint mismatch');
  if (!slh_dsa_sha2_128s.verify(bytes(envelope.pqSignature.value), message, bytes(envelope.pqPublicKey))) throw new Error('Invalid SLH-DSA signature');
  $('verification').textContent = '✓ Ed25519 and SLH-DSA signatures are valid. Pinned key matches. Software signatures, no hardware attestation.';
  $('status').textContent = 'Verified in this browser.';
});
function showSignedOut() {
  authGeneration++;
  currentUser = null; envelope = null; historyItems = []; reportCursor = null;
  resourceEdited = false; $('resource').value = '';
  $('auth-panel').hidden = false; $('workspace').hidden = true; $('account-nav').hidden = true;
  $('account-id').textContent = ''; $('access-key').value = ''; $('recovery-key').value = ''; $('current-access-key').value = ''; $('agent-token').value = '';
  clearCredentials();
  reviewedConnectionCode = null;
  $('connection-review').hidden = true; $('connection-status').textContent = '';
  $('connection-code').value = ''; $('download').removeAttribute('href');
  $('status').textContent = 'Waiting for a resource.'; $('verification').textContent = '';
  $('agent-status').textContent = ''; $('security-status').textContent = '';
  $('token-result').hidden = true; $('results').hidden = true;
  showRecommendations();
  for (const id of ['report-history', 'agent-list', 'report', 'checks', 'metrics', 'identity-details', 'treasury-details', 'repository-details', 'specialist-details', 'backup-details']) $(id).replaceChildren();
}
async function loadHistory({ append = false } = {}) {
  const account = currentUser?.id;
  if (!account) return;
  const url = new URL('/api/reports', location.origin);
  if (append && reportCursor) url.searchParams.set('cursor', reportCursor);
  const result = await request(url.pathname + url.search);
  if (currentUser?.id !== account) return;
  historyItems = append ? [...historyItems, ...result.items] : result.items;
  reportCursor = result.nextCursor; historyExpanded = append;
  $('report-history').replaceChildren();
  for (const item of historyItems) {
    const row = document.createElement('tr');
    const source = item.payment?.network === 'eip155:84532' ? `${item.source.toUpperCase()} · Paid on testnet` : item.source.toUpperCase();
    const summary = item.resource.type === 'backup' ? backupOutcomes[item.backupWrapping] ?? 'Backup header inspection' :
      item.resource.type === 'repo' ? 'Isolated repository analysis' :
      `Endpoints ${item.levels.endpoints ?? '—'} · Treasury ${item.levels.treasury ?? '—'}`;
    for (const text of [item.resource.value, new Date(item.createdAt).toLocaleString('en-US'), source, summary]) {
      const cell = document.createElement('td'); cell.textContent = text; row.append(cell);
    }
    const cell = document.createElement('td'), link = document.createElement('a');
    link.href = `/r/${item.id}`; link.textContent = 'View analysis'; cell.append(link); row.append(cell);
    $('report-history').append(row);
  }
  $('history-empty').hidden = historyItems.length > 0;
  $('more-reports').hidden = !reportCursor;
}
async function loadAgents() {
  const account = currentUser?.id;
  const result = await request('/api/agents');
  if (currentUser?.id !== account) return;
  $('agent-list').replaceChildren();
  for (const item of result.items) {
    const row = document.createElement('li'), text = document.createElement('span'), revoke = document.createElement('button');
    text.textContent = `${item.name} · Last used: ${item.lastUsedAt ? new Date(item.lastUsedAt).toLocaleString('en-US') : 'Never'} · Expires ${new Date(item.expiresAt).toLocaleDateString('en-US')} · ${item.scopes.join(', ')}`;
    revoke.textContent = 'Revoke'; revoke.className = 'secondary';
    revoke.onclick = () => run(async () => { await request(`/api/agents/${item.id}`, { method: 'DELETE' }); await loadAgents(); $('agent-token').value = ''; $('token-result').hidden = true; $('agent-status').textContent = 'Connection revoked. Existing analyses remain in your account.'; });
    row.append(text, revoke); $('agent-list').append(row);
  }
}
async function reviewConnection() {
  const account = currentUser?.id, generation = authGeneration;
  const code = $('connection-code').value.trim().toUpperCase();
  $('connection-code').value = code;
  const info = await request(`/auth/device/info?code=${encodeURIComponent(code)}`);
  if (currentUser?.id !== account || authGeneration !== generation) return;
  reviewedConnectionCode = code;
  $('connection-description').textContent = `${info.name} requests access to create and read analyses in your account. The credential expires after 30 days and can be revoked below.`;
  $('connection-review').hidden = false; $('approve-connection').disabled = info.approved;
  $('connection-status').textContent = info.approved ? 'Already approved. Return to your client.' : 'Review the client name, then approve the connection.';
}
async function enterWorkspace(user) {
  currentUser = user;
  $('auth-panel').hidden = true; $('workspace').hidden = false; $('account-nav').hidden = false;
  $('account-id').textContent = `Account ${user.id.slice(0, 8)}`; $('account-id').title = user.id; $('access-key').value = ''; $('auth-status').textContent = '';
  clearCredentials();
  const health = await request('/health'); $('trusted-key').value = health.signingKeyFingerprint; $('trusted-pq-key').value = health.pqSigningKeyFingerprint ?? '';
  if (currentUser?.id !== user.id) return;
  $('checkout-panel').hidden = !health.checkout;
  if (health.checkout) {
    const target = health.checkout.targets.find(name => name.endsWith('.eth')) ?? location.hostname;
    if (!resourceEdited) $('resource').value = target;
    $('checkout-command').textContent = `npx q-squad buy ${target}`;
  }
  await Promise.all([loadHistory(), loadAgents()]);
  if (currentUser?.id !== user.id) return;
  const id = /^\/r\/([0-9a-f-]{36})$/.exec(location.pathname)?.[1];
  if (id) await run(async () => showReport(await request(`/r/${id}.json`)));
  else if (!resourceEdited && !envelope) $('status').textContent = 'Ready. Analyses from your connected agents appear here automatically.';
  const code = new URL(location.href).searchParams.get('code');
  if (code) { $('connection-code').value = code; await run(reviewConnection); }
  if (location.pathname === '/connect') $('connect-panel').scrollIntoView({ behavior: 'smooth' });
}
function clearCredentials() {
  pendingCredentials = null;
  $('new-access-key').value = ''; $('new-recovery-key').value = '';
  $('credentials-panel').hidden = true; $('keys-saved').checked = false; $('saved-sign-in').disabled = true;
  $('credentials-status').textContent = '';
}
function showCredentials(result, description) {
  showSignedOut();
  pendingCredentials = result;
  $('auth-panel').hidden = true; $('credentials-panel').hidden = false;
  $('credentials-description').textContent = `${description} Account: ${result.user.id}`;
  $('new-access-key').value = result.accessKey; $('new-recovery-key').value = result.recoveryKey;
}
