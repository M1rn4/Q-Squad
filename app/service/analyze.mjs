import { randomUUID } from 'node:crypto';
import { checkIdsFor, classifyResource, computeLevels } from '../../shared/checks.mjs';
import { resolveAgent } from '../../ens/index.mjs';
import { scanWeb } from '../specialists/web.mjs';
import { scanBackup } from '../specialists/backup.mjs';
import { buildRecommendations } from '../specialists/recommendations.mjs';

export function analyze(resource) {
  const target = classifyResource(resource);
  const checks = checkIdsFor(target.type).map(id => ({
    id,
    status: id.startsWith('web.') && target.type === 'wallet' ? 'not_applicable' : 'not_observed',
    reason: 'not_implemented',
  }));
  return {
    schemaVersion: '0.1', id: randomUUID(), createdAt: new Date().toISOString(),
    resource: target, checks, levels: computeLevels(checks, target.type), recommendations: [],
    limitations: ['Local development build.', 'Checks run only when explicitly configured.', 'Ed25519 + SLH-DSA signatures; no hardware attestation.', 'No safety level inferred from missing observations.'],
  };
}

export async function analyzeResource(resource, { ens, scanner, walletAnalyzer, chainAnalyzers = {}, repositoryAnalyzer } = {}) {
  const report = analyze(resource);
  if (report.resource.type === 'backup') {
    const { evidence, check } = await scanBackup(report.resource.value);
    report.backup = evidence;
    Object.assign(report.checks[0], check, { evidence: { stanzaTypes: evidence.stanzaTypes } });
    report.recommendations = buildRecommendations([{ target: report.resource, checks: report.checks }]);
    report.limitations = [
      'Inspection of the age header in a registered synthetic backup.',
      'Header authentication, payload integrity and restore testing require the file key and are outside this analysis.',
    ];
    return report;
  }
  if (report.resource.type === 'repo' && repositoryAnalyzer) {
    const evidence = await repositoryAnalyzer();
    report.repository = evidence;
    const compiled = evidence.compileStatus === 'SUCCEEDED' && evidence.exitCode === 0;
    const [build, signing] = report.checks;
    Object.assign(build, { status: compiled ? 'pass' : 'fail', reason: compiled ? 'isolated_python_compilation_succeeded' : 'isolated_python_compilation_failed' });
    if (compiled) {
      const lines = evidence.ed25519ImportLines;
      const reason = evidence.url ? 'classical_ed25519_test_fixture_observed' : 'classical_ed25519_import_observed';
      Object.assign(signing, lines.length
        ? { status: 'fail', reason, evidence: { path: evidence.path, lines } }
        : { status: 'not_observed', reason: 'ed25519_import_not_observed' });
    }
    report.recommendations = buildRecommendations([{ target: report.resource, checks: report.checks }]);
    report.limitations = [
      `Repository scan scoped to ${evidence.path} at the recorded Git commit.`,
      'Python bytecode compilation and a static Ed25519 import check. Dependencies and application execution are outside this scan.',
      'VM lifecycle and network observations are signed by the analyzer. Hardware attestation is unavailable.',
    ];
    return report;
  }
  const remediationSources = [];
  if (report.resource.type === 'agent' && ens?.client) try {
    report.agent = await resolveAgent(report.resource.value, {
      client: ens.client, registration: ens.registrations?.[report.resource.value],
    });
    const check = report.checks.find(c => c.id === 'agent.identity.verified');
    Object.assign(check, { status: report.agent.identity.status, reason: report.agent.identity.reason,
      evidence: { chainId: report.agent.chainId, blockNumber: report.agent.blockNumber, name: report.agent.name } });
    remediationSources.push({ target: report.resource, checks: [check] });
    report.limitations[1] = 'ENS read from configured RPC; endpoint and wallet risk checks pending.';
  } catch {
    Object.assign(report.checks.find(c => c.id === 'agent.identity.verified'), { status: 'not_observed', reason: 'ens_resolution_failed' });
  }
  const urls = report.resource.type === 'web' ? [report.resource.value] :
    report.agent?.identity.status === 'pass' ? [...new Set(report.agent.endpoints.filter(e => e.status === 'declared').map(e => e.url))].slice(0, 3) : [];
  if (scanner && urls.length) {
    const observations = await Promise.all(urls.map(url => scanWeb(url, scanner).catch(() => [])));
    for (const [index, checks] of observations.entries()) {
      remediationSources.push({ target: { type: 'web', value: urls[index] }, checks: checks.length ? checks :
        [{ id: 'web.tls.v13', reason: 'incomplete_endpoint_observation' }] });
    }
    for (const id of ['web.tls.v13', 'web.tls.hybrid_kex', 'web.tls.tls12_fallback', 'web.http.hsts']) {
      const checks = observations.map(o => o.find(c => c.id === id));
      const complete = checks.length === 1 || checks.every(c => c?.status === 'pass');
      const chosen = checks.find(c => c?.status === 'fail') ?? (complete ? checks[0] : undefined) ??
        { status: 'not_observed', reason: 'incomplete_endpoint_observation' };
      Object.assign(report.checks.find(c => c.id === id), chosen);
    }
  }
  if (walletAnalyzer) {
    const accounts = report.resource.type === 'wallet' ? [{ address: report.resource.value }] :
      report.agent?.identity.status === 'pass' ? [...report.agent.accounts.filter(a => a.verified),
        ...(ens?.treasuries?.[report.resource.value] ?? []).map(address => ({ address, association: 'operator_configured' })),
        ...(report.agent.payment?.accepts ?? []).filter((entry, index, all) => entry.payTo && chainAnalyzers[entry.chainId] &&
          all.findIndex(other => other.chainId === entry.chainId && other.payTo === entry.payTo) === index)
          .map(entry => ({ address: entry.payTo, chainId: entry.chainId, association: 'ens_payment_preference' }))] : [];
    if (accounts.length) {
      report.wallets = await Promise.all(accounts.map(async account => {
        const association = account.association ?? (account.verified ? 'ensip28_verified' : 'direct_input');
        try { return { ...await (chainAnalyzers[account.chainId] ?? walletAnalyzer)(account), association }; }
        catch { return { address: account.address, association, checks: ['wallet.key.exposed', 'wallet.account.type', 'contract.admin_keys.exposed', 'wallet.value_at_risk', 'vault.pq_codehash']
          .map(id => ({ id, status: 'not_observed', reason: 'wallet_rpc_unavailable' })) }; }
      }));
      for (const wallet of report.wallets) {
        remediationSources.push({ target: { type: 'wallet', value: wallet.address }, checks: wallet.checks });
      }
      for (const id of ['wallet.key.exposed', 'wallet.account.type', 'contract.admin_keys.exposed', 'wallet.value_at_risk', 'vault.pq_codehash']) {
        const candidates = report.wallets.map(w => w.checks.find(c => c.id === id)).filter(Boolean);
        const selected = candidates.find(c => c.status === 'fail') ?? candidates.find(c => c.status === 'not_observed') ?? candidates[0];
        if (selected) Object.assign(report.checks.find(c => c.id === id), selected);
      }
    }
  }
  report.levels = computeLevels(report.checks, report.resource.type);
  report.recommendations = buildRecommendations(remediationSources);
  return report;
}
