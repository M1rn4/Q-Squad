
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

function extraCheckLines(result) {
  if (!result) return [];
  if (result.reason === 'extra_check_not_observed') return ['The extra check could not be completed.'];
  const key = result.keyType === 'rsa' ? `RSA ${result.keySize}` : result.keyType === 'ec' ? `ECDSA ${result.curve}` : result.keyType;
  return [
    ...(key ? [`Certificate key: ${key} (${result.reason === 'certificate_key_classical' ? 'classical' : 'post-quantum'})`,
      `Certificate signed with ${result.signatureAlgorithm} by ${result.issuer}, valid until ${result.validTo.slice(0, 10)}`] : []),
    ...(result.copies ?? []).map(copy => `${copy.file}: ${copy.wrapping} key wrapping (${copy.stanzaTypes.join(', ')}), SHA-256 ${short(copy.sha256)}`),
  ];
}

export function summarizeOrder({ specialist, settlement, verification, envelope }) {
  const report = envelope.report;
  const findings = report.recommendations.map(({ priority, kind, title, finding, action, verification: verify, source }) =>
    ({ priority, kind, title, finding, fix: action, verify, ...(source ? { fromExtraCheck: source } : {}) }));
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
  const evaluation = report.evaluation && { model: report.evaluation.model, extraCheck: report.evaluation.decision.check,
    reason: report.evaluation.decision.reason, result: extraCheckLines(report.evaluation.result) };
  return {
    reportId: report.id, createdAt: report.createdAt, target: report.resource.value, targetKind: kinds[report.resource.type] ?? report.resource.type,
    findings, counts: { high: count('high'), medium: count('medium'), low: count('low') }, checks, ...(repository ? { repository } : {}),
    ...(evaluation ? { evaluation } : {}), limitations: report.limitations ?? [],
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
    `${summary.targetKind} · analysis ${summary.reportId}`,
    '',
    findings.length ? `WHAT TO FIX: ${findings.length} finding${findings.length === 1 ? '' : 's'} (${tally})` : 'WHAT TO FIX: nothing in the checks that ran',
  ];
  findings.forEach((item, index) => lines.push('', `${index + 1}. [${item.priority.toUpperCase()}] ${item.title}${item.fromExtraCheck ? ' (from the extra check)' : ''}`,
    `   Found:  ${item.finding}`, `   Fix:    ${item.fix}`, `   Verify: ${item.verify}`));
  lines.push('', 'WHAT WAS CHECKED', ...summary.checks.map(check => `  ${marks[check.state]} ${check.text}`));
  if (summary.evaluation) {
    const { evaluation } = summary;
    lines.push('', 'SELLER\'S DECISION', `  The seller's model (${evaluation.model}) ${evaluation.extraCheck ? `ran one extra check: ${evaluation.extraCheck}` : 'ran no extra check'}`,
      `  Reason: ${evaluation.reason}`, ...evaluation.result.map(line => `  ${line}`));
  }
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

export function renderHtml(summary) {
  const { counts, findings, payment, signatures } = summary;
  const chip = (level, label) => `<span class="chip ${level}">${escape(label)}</span>`;
  const finding = (item, index) => `<article class="finding ${item.priority}">
    <header>${chip(item.priority, item.priority)}${item.fromExtraCheck ? chip('low', 'extra check') : ''}<h3>${index + 1}. ${escape(item.title)}</h3></header>
    <dl><dt>What we found</dt><dd>${escape(item.finding)}</dd><dt>How to fix it</dt><dd>${escape(item.fix)}</dd><dt>How to verify</dt><dd>${escape(item.verify)}</dd></dl>
  </article>`;
  const repository = summary.repository ? `<section><h2>Evidence</h2><dl class="facts">
    <dt>Commit</dt><dd class="mono">${escape(summary.repository.commit)}</dd><dt>Sampled file</dt><dd class="mono">${escape(summary.repository.file)}</dd>
    <dt>Isolated VM build</dt><dd>${escape(summary.repository.build)} · network ${escape(summary.repository.network)}</dd></dl></section>` : '';
  const evaluation = summary.evaluation ? `<section><h2>Seller's decision</h2><dl class="facts">
    <dt>Model</dt><dd class="mono">${escape(summary.evaluation.model)}</dd>
    <dt>Decision</dt><dd>${summary.evaluation.extraCheck ? `Ran one extra check: <span class="mono">${escape(summary.evaluation.extraCheck)}</span>` : 'No extra check'}</dd>
    <dt>Reason</dt><dd>${escape(summary.evaluation.reason)}</dd>
    ${summary.evaluation.result.length ? `<dt>Result</dt><dd>${summary.evaluation.result.map(escape).join('<br>')}</dd>` : ''}</dl></section>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Post-quantum analysis and mitigation plan · ${escape(summary.target)}</title>
<style>
  :root { color-scheme: dark; --bg:#0d1620; --card:#142230; --line:#26394b; --ink:#eaf2fb; --muted:#9db0c4; --mint:#7fe0c3; --amber:#ffc27a; --red:#ff8f7e; --blue:#7fc4ff; }
  * { box-sizing: border-box; } body { margin:0; background:var(--bg); color:var(--ink); font:17px/1.55 -apple-system, "Helvetica Neue", Arial, sans-serif; }
  main { max-width: 980px; margin: 0 auto; padding: 44px 40px 56px; }
  .eyebrow { color:var(--mint); font-weight:700; letter-spacing:.14em; font-size:13px; text-transform:uppercase; }
  h1 { font-size:38px; line-height:1.15; margin:10px 0 6px; overflow-wrap:anywhere; } h2 { font-size:15px; letter-spacing:.12em; text-transform:uppercase; color:var(--muted); margin:38px 0 14px; }
  .meta { color:var(--muted); font-family:-apple-system, "Helvetica Neue", Arial, sans-serif; } .mono { font-family: ui-monospace, Menlo, monospace; font-size:14px; overflow-wrap:anywhere; }
  .tally { display:flex; gap:14px; margin:26px 0 0; flex-wrap:wrap; }
  .tally div { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:14px 20px; min-width:150px; }
  .tally strong { display:block; font-size:34px; line-height:1.1; } .tally span { color:var(--muted); font-size:14px; }
  .tally .high strong { color:var(--red); } .tally .medium strong { color:var(--amber); } .tally .low strong { color:var(--blue); } .tally .ok strong { color:var(--mint); }
  .finding { background:var(--card); border:1px solid var(--line); border-left:5px solid var(--amber); border-radius:14px; padding:20px 24px; margin:0 0 16px; }
  .finding.high { border-left-color:var(--red); } .finding.low { border-left-color:var(--blue); }
  .finding header { display:flex; gap:12px; align-items:center; } .finding h3 { margin:0; font-size:22px; }
  .chip { font-size:12px; font-weight:800; letter-spacing:.1em; text-transform:uppercase; border-radius:999px; padding:4px 11px; background:#3a2a16; color:var(--amber); }
  .chip.high { background:#40201c; color:var(--red); } .chip.low { background:#16304a; color:var(--blue); }
  dl { margin:14px 0 0; display:grid; grid-template-columns: 150px 1fr; gap:8px 18px; } dt { color:var(--muted); font-size:14px; padding-top:2px; } dd { margin:0; }
  ul.checks { list-style:none; margin:0; padding:0; background:var(--card); border:1px solid var(--line); border-radius:14px; }
  ul.checks li { padding:12px 20px; border-top:1px solid var(--line); display:flex; gap:14px; } ul.checks li:first-child { border-top:0; }
  .mark { width:22px; font-weight:800; } .ok .mark { color:var(--mint); } .risk .mark { color:var(--red); } .warn .mark { color:var(--amber); } .note .mark, .unknown .mark { color:var(--muted); }
  .facts { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:18px 22px; margin:0; }
  footer { margin-top:34px; color:var(--muted); font-size:14px; }
</style></head><body><main>
  <div class="eyebrow">Post-quantum analysis and mitigation plan</div>
  <h1>${escape(summary.target)}</h1>
  <div class="meta">${escape(summary.targetKind)} · ${escape(summary.createdAt.slice(0, 16).replace('T', ' '))} UTC · analysis ${escape(summary.reportId)}</div>
  <div class="tally">
    <div class="high"><strong>${counts.high}</strong><span>high priority</span></div>
    <div class="medium"><strong>${counts.medium}</strong><span>medium</span></div>
    <div class="low"><strong>${counts.low}</strong><span>low</span></div>
    <div class="ok"><strong>${summary.checks.filter(check => check.state === 'ok').length}/${summary.checks.length}</strong><span>checks passed</span></div>
  </div>
  <section><h2>What to fix</h2>${findings.length ? findings.map(finding).join('\n') : '<p>Nothing to fix in the checks that ran.</p>'}</section>
  <section><h2>What was checked</h2><ul class="checks">${summary.checks.map(check =>
    `<li class="${check.state}"><span class="mark">${marks[check.state]}</span><span>${escape(check.text)}</span></li>`).join('')}</ul></section>
  ${evaluation}
  ${repository}
  <section><h2>Proof of purchase</h2><dl class="facts">
    <dt>Seller</dt><dd>${escape(summary.seller.name)} · ERC-8004 agent #${escape(summary.seller.agentId)} · ${summary.seller.hiredThrough ? `specialist listed by ${escape(summary.seller.hiredThrough)} in ENS` : 'found through ENS'}</dd>
    <dt>Paid</dt><dd>${escape(payment.amountTestUsdc)} test USDC on ${escape(payment.network)} with x402</dd>
    <dt>Paid to</dt><dd class="mono">${escape(payment.payTo)}<br><span class="meta">the payee the ENS name publishes</span></dd>
    <dt>Transaction</dt><dd class="mono">${escape(payment.transaction)}</dd>
    <dt>Signatures</dt><dd>${signatures.verified ? 'Verified on this machine' : 'Not verified'} · ${escape(signatures.classical)} + ${escape(signatures.postQuantum)} (post-quantum)</dd>
  </dl></section>
  <footer>${summary.limitations.map(escape).join(' ')}</footer>
</main></body></html>
`;
}

export async function saveReport(directory, result) {
  const summary = summarizeOrder(result);
  const slug = summary.target.replace(/^https:\/\//, '').replace(/\/$/, '').replace(/[^A-Za-z0-9.-]+/g, '-').slice(0, 60);
  const base = resolve(directory, `${slug}-${summary.reportId.slice(0, 8)}`);
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(`${base}.html`, renderHtml(summary)),
    writeFile(`${base}.json`, `${JSON.stringify(result.envelope, null, 2)}\n`),
  ]);
  const shown = path => { const local = relative(process.cwd(), path); return local.startsWith('..') ? path : `./${local}`; };
  const files = { html: shown(`${base}.html`), json: shown(`${base}.json`) };
  return { summary: { ...summary, files }, text: renderText(summary, files), files };
}
