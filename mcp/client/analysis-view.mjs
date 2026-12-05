
import { mkdir, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { formatUnits } from 'viem';

const kinds = { web: 'Website', repo: 'Code repository', agent: 'Agent (ENS name)', wallet: 'Wallet', backup: 'Encrypted backup' };

const outcomes = {
  tls13_negotiated: ['ok', 'TLS 1.3 is available'],
  tls13_not_negotiated: ['warn', 'TLS 1.3 was not negotiated'],
  hybrid_group_negotiated: ['ok', 'Post-quantum key exchange is on (X25519MLKEM768)'],
  hybrid_group_not_observed: ['risk', 'No post-quantum key exchange (X25519MLKEM768 not accepted)'],
  tls12_negotiated: ['note', 'Older TLS 1.2 connections are still accepted'],
  tls12_not_negotiated: ['ok', 'TLS 1.2 is not accepted'],
  hsts_enabled: ['ok', 'HSTS is enabled'],
  hsts_missing_or_disabled: ['warn', 'HSTS is missing'],
  http_not_observed: ['unknown', 'The HTTPS response could not be observed'],
  isolated_python_compilation_succeeded: ['ok', 'The sampled code built in an isolated VM with networking off'],
  isolated_python_compilation_failed: ['warn', 'The sampled code did not build in the isolated VM'],
  classical_ed25519_test_fixture_observed: ['risk', 'Classical Ed25519 signatures are used (not quantum-safe)'],
  classical_ed25519_import_observed: ['risk', 'Classical Ed25519 signing keys are used (not quantum-safe)'],
  ed25519_import_not_observed: ['ok', 'No Ed25519 use in the sampled file'],
};
const marks = { ok: '✓', risk: '✗', warn: '!', note: '·', unknown: '?' };
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const short = value => `${value.slice(0, 10)}…${value.slice(-8)}`;

export function summarizeOrder({ specialist, settlement, verification, envelope }) {
  const report = envelope.report;
  const findings = report.recommendations.map(({ priority, kind, title, finding, action, verification: verify }) => ({ priority, kind, title, finding, fix: action, verify }));
  const count = priority => findings.filter(item => item.priority === priority).length;
  const checks = report.checks.filter(check => check.reason !== 'not_implemented').map(check => {
    const [state, text] = outcomes[check.reason] ?? ['unknown', check.reason.replaceAll('_', ' ')];
    return { id: check.id, state, text };
  });
  const repository = report.repository && {
    url: report.repository.url, commit: report.repository.commit, file: report.repository.path,
    build: `${report.repository.compileStatus} (exit ${report.repository.exitCode})`, vmSession: report.repository.sessionId,
    network: `inbound ${report.repository.inboundEnabled ? 'on' : 'off'}, outbound ${report.repository.outboundEnabled ? 'on' : 'off'}`,
  };
  return {
    reportId: report.id, createdAt: report.createdAt, target: report.resource.value, targetKind: kinds[report.resource.type] ?? report.resource.type,
    findings, counts: { high: count('high'), medium: count('medium'), low: count('low') }, checks, ...(repository ? { repository } : {}),
    limitations: report.limitations ?? [],
    seller: { name: specialist.ens.name ?? report.specialist?.name, agentId: specialist.agentId, ...(specialist.hiredThrough ? { hiredThrough: specialist.hiredThrough } : {}) },
    payment: { amountTestUsdc: formatUnits(BigInt(settlement.amount), 6), network: 'Base Sepolia', payTo: settlement.payTo,
      payeeSource: 'ENS payment records of the seller', transaction: settlement.transaction, block: String(settlement.block) },
    signatures: { verified: verification.valid === true, classical: envelope.signature.algorithm, postQuantum: envelope.pqSignature.algorithm },
  };
}

export function renderText(summary, files) {
  const { counts, findings } = summary;
  const tally = ['high', 'medium', 'low'].filter(level => counts[level]).map(level => `${counts[level]} ${level}`).join(', ');
  const lines = [
    `POST-QUANTUM ANALYSIS AND MITIGATION PLAN: ${summary.target}`,
    `${summary.targetKind} · report ${summary.reportId}`,
    '',
    findings.length ? `WHAT TO FIX: ${findings.length} finding${findings.length === 1 ? '' : 's'} (${tally})` : 'WHAT TO FIX: nothing in the checks that ran',
  ];
  findings.forEach((item, index) => lines.push('', `${index + 1}. [${item.priority.toUpperCase()}] ${item.title}`,
    `   Found:  ${item.finding}`, `   Fix:    ${item.fix}`, `   Verify: ${item.verify}`));
  lines.push('', 'WHAT WAS CHECKED', ...summary.checks.map(check => `  ${marks[check.state]} ${check.text}`));
  if (summary.repository) {
    const { repository } = summary;
    lines.push('', 'EVIDENCE', `  Commit ${repository.commit}`, `  File ${repository.file}`,
      `  Isolated VM build: ${repository.build}; network ${repository.network}`);
  }
  lines.push('', 'PROOF OF PURCHASE',
    `  Seller: ${summary.seller.name} (ERC-8004 agent #${summary.seller.agentId}), ${summary.seller.hiredThrough ? `the specialist ${summary.seller.hiredThrough} lists for this kind of target in ENS` : 'found through ENS'}`,
    `  Paid: ${summary.payment.amountTestUsdc} test USDC on ${summary.payment.network} to ${summary.payment.payTo} (the payee the ENS name publishes)`,
    `  Transaction: ${summary.payment.transaction}`,
    `  Signatures: ${summary.signatures.verified ? 'verified' : 'NOT verified'} · ${summary.signatures.classical} + ${summary.signatures.postQuantum} (post-quantum)`);
  if (files) lines.push('', 'SAVED', `  Readable analysis: ${files.html}`, `  Signed original: ${files.json}`);
  return lines.join('\n');
}
