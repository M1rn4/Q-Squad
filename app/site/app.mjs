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
