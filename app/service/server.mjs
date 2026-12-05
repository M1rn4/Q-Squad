import { createServer } from 'node:http';
import { analyzeResource } from './analyze.mjs';
import { createLocalSigner } from './signing.mjs';
import { verifyReport } from '../../shared/verify.mjs';
import { createReportStore } from './store.mjs';
import { createAccounts, HttpError, sessionCookie } from './accounts.mjs';
import { handleMcp } from '../../mcp/server/index.mjs';
import { BACKUP_DEMO_TARGETS, classifyResource, REPOSITORY_DEMO_TARGET } from '../../shared/checks.mjs';

async function jsonBody(req) {
  if (req.body !== undefined) {
    const raw = typeof req.body === 'string' || Buffer.isBuffer(req.body) ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > 8192) throw new HttpError(413, 'body_too_large');
    return JSON.parse(raw.toString());
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new HttpError(413, 'body_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createApp({ signer = createLocalSigner(), ens, scanner, walletAnalyzer, chainAnalyzers, repositoryAnalyzer, agentProfile,
  repositoryTarget = REPOSITORY_DEMO_TARGET, reportDirectory, accountStore, reportStore,
  publicOrigin, publicOrigins = [], payments, hostedCheckout, fullAllowlist = [], specialistAnalyzer } = {}) {
  const accounts = accountStore ?? createAccounts({ directory: reportDirectory });
  const reports = reportStore ?? createReportStore({ database: accounts.database });
  const hostedOrigins = [...new Set([publicOrigin, ...publicOrigins].filter(Boolean))].map(value => new URL(value));
  if (hostedOrigins.some(origin => origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)) throw new Error('https_public_origin_required');
  const completedPayments = new Map(), pendingPayments = new Set(), attempts = new Map();
  const limit = async (key, maximum) => {
    if (accounts.limit) return accounts.limit(key, maximum);
    const now = Date.now();
    if (attempts.size > 1000) for (const [id, entry] of attempts) if (entry.expiresAt <= now) attempts.delete(id);
    let entry = attempts.get(key);
    if (!entry || entry.expiresAt <= now) { entry = { count: 0, expiresAt: now + 60_000 }; attempts.set(key, entry); }
    if (++entry.count > maximum) throw new HttpError(429, 'too_many_attempts');
  };
  const sessionOnly = principal => { if (principal.kind !== 'session') throw new HttpError(403, 'browser_session_required'); };
  const requireScope = (principal, scope) => {
    if (principal.kind === 'agent' && !principal.scopes.includes(scope)) throw new HttpError(403, 'insufficient_scope');
  };
  const prepareReport = async (principal, resource, source) => {
    const report = await analyzeResource(resource, { ens, scanner, walletAnalyzer, chainAnalyzers, repositoryAnalyzer });
    report.accountId = principal.user.id;
    report.createdVia = source;
    report.requesterConnectionId = principal.kind === 'agent' ? principal.tokenId : null;
    if (hostedOrigins.length && !['repo', 'backup'].includes(report.resource.type)) report.limitations[0] = 'Hosted MVP preview; blockchain observations use the configured Sepolia RPC.';
    return report;
  };
  const makeReport = async (...args) => signer.sign(await prepareReport(...args));
  const performScan = async (principal, { resource: input, profile = 'basic', payment }, { source, onPayment, resourceUrl, door } = {}) => {
    requireScope(principal, 'analysis:create');
    if (!['basic', 'full'].includes(profile)) throw new HttpError(422, 'invalid_profile');
    const target = classifyResource(input);
    const repository = target.type === 'repo';
    const backup = target.type === 'backup';
    const resource = repository || backup ? target.value : input;
    if (backup) {
      if (!BACKUP_DEMO_TARGETS.includes(resource)) throw new HttpError(403, 'backup_target_not_allowed');
      if (profile !== 'full') throw new HttpError(422, 'backup_paid_scan_required');
    }
    if (repository) {
      if (resource !== repositoryTarget) throw new HttpError(403, 'repository_target_not_allowed');
      if (!repositoryAnalyzer) throw new HttpError(503, 'repository_sandbox_unavailable');
      if (profile !== 'full') throw new HttpError(422, 'repository_paid_scan_required');
    }
    if (profile === 'basic') {
      const envelope = await makeReport(principal, resource, source);
      await reports.put(principal.user.id, envelope, source);
      return envelope;
    }
    if (!payments) throw new HttpError(422, 'paid_scans_not_implemented');
    if (target.type !== 'web' && !fullAllowlist.includes(resource)) throw new HttpError(403, 'full_target_not_allowed');
    await payments.refresh?.();
    await specialistAnalyzer?.check?.(target.type, door);
    if (!payment) {
      const error = new HttpError(402, 'payment_required');
      error.paymentRequired = hostedCheckout ? payments.required(resourceUrl, resource) :
        repository ? payments.requiredFor(resourceUrl, resource) : payments.required;
      throw error;
    }
    if (repository && payment.resource?.url !== resourceUrl) throw new HttpError(402, 'invalid_payment_resource');
    if (hostedCheckout) {
      try {
        const result = await hostedCheckout({ principal, resource, resourceUrl, source, payment, sign: report => signer.sign(report), prepareReport: async () => {
          const specialist = specialistAnalyzer ? await specialistAnalyzer({ type: target.type }) : undefined;
          const report = await prepareReport(principal, resource, source);
          if (specialist) report.specialist = specialist;
          if (report.checks.every(check => ['not_observed', 'not_applicable'].includes(check.status))) throw new HttpError(422, 'scan_has_no_observations');
          return report;
        } });
        onPayment?.(result.receipt);
        return result.envelope;
      } catch (error) {
        if (error instanceof HttpError && [402, 502].includes(error.status)) {
          error.paymentRequired = { ...payments.required(resourceUrl, resource), error: error.message };
        }
        throw error;
      }
    }
    const nonce = payment?.payload?.authorization?.nonce;
    if (typeof nonce !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(nonce)) throw new HttpError(402, 'invalid_payment');
    const completed = completedPayments.get(nonce);
    if (completed) {
      if (completed.userId !== principal.user.id || completed.resource !== resource) throw new HttpError(409, 'payment_resource_conflict');
      onPayment?.(completed.receipt);
      return completed.envelope;
    }
    if (pendingPayments.has(nonce)) throw new HttpError(409, 'payment_in_progress');
    pendingPayments.add(nonce);
    try {
      if (!(await payments.verify(payment)).isValid) throw new HttpError(402, 'payment_not_verified');
      const envelope = await makeReport(principal, resource, source);
      if (envelope.report.checks.every(check => ['not_observed', 'not_applicable'].includes(check.status))) throw new HttpError(422, 'scan_has_no_observations');
      const receipt = await payments.settle(payment);
      let result = envelope;
      if (repository) {
        const [{ amount, asset, payTo }] = payments.required.accepts;
        const payment = { network: receipt.network, asset, amount, recipient: payTo, transaction: receipt.transaction };
        result = signer.sign({ ...envelope.report, payment });
      }
      await reports.put(principal.user.id, result, source);
      completedPayments.set(nonce, { userId: principal.user.id, resource, envelope: result, receipt });
      onPayment?.(receipt);
      return result;
    } finally { pendingPayments.delete(nonce); }
  };
}
