import { createServer } from 'node:http';
import { getAddress, isAddress, verifyMessage } from 'viem';
import { createSiweMessage, generateSiweNonce, parseSiweMessage, validateSiweMessage } from 'viem/siwe';
import { analyzeResource } from './analyze.mjs';
import { createLocalSigner } from './signing.mjs';
import { verifyReport } from '../../shared/verify.mjs';
import { createReportStore } from './store.mjs';
import { createAccounts, HttpError, sessionCookie } from './accounts.mjs';
import { handleMcp } from '../../mcp/server/index.mjs';
import { BACKUP_DEMO_TARGETS, classifyResource, REPOSITORY_DEMO_TARGET } from '../../shared/checks.mjs';

const WALLET_CHAIN_ID = 84532;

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
  publicOrigin, publicOrigins = [], payments, hostedCheckout, fullAllowlist = [], specialistAnalyzer, evaluator } = {}) {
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
  const owner = async principal => {
    await accounts.claimWalletAnalyses?.(principal.user.id);
    return principal.user.id;
  };
  const walletProof = async ({ message, signature }, origin, purpose, userId) => {
    if (typeof message !== 'string' || message.length > 1200 || typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new HttpError(401, 'wallet_signature_invalid');
    const challenge = await accounts.consumeWalletChallenge(message);
    if (!challenge || challenge.purpose !== purpose || (challenge.userId ?? null) !== userId) throw new HttpError(401, 'wallet_challenge_expired');
    const fields = parseSiweMessage(message);
    const bound = validateSiweMessage({ message: fields, address: challenge.address, domain: new URL(origin).host }) && fields.uri === origin && fields.chainId === WALLET_CHAIN_ID;
    if (!bound || !await verifyMessage({ address: getAddress(challenge.address), message, signature }).catch(() => false)) throw new HttpError(401, 'wallet_signature_invalid');
    return challenge.address;
  };
  const admit = ({ resource: input, profile = 'basic' }) => {
    if (!['basic', 'full'].includes(profile)) throw new HttpError(422, 'invalid_profile');
    let target;
    try { target = classifyResource(input); } catch (error) {
      throw new HttpError(422, /^[a-z][a-z0-9_]{2,60}$/.test(error.message) ? error.message : 'invalid_resource');
    }
    const repository = target.type === 'repo';
    const backup = target.type === 'backup';
    const web = target.type === 'web';
    const resource = repository || backup || web ? target.value : input;
    if (backup) {
      if (!BACKUP_DEMO_TARGETS.includes(resource)) throw new HttpError(403, 'backup_target_not_allowed');
      if (profile !== 'full') throw new HttpError(422, 'backup_paid_scan_required');
    }
    if (repository) {
      if (resource !== repositoryTarget) throw new HttpError(403, 'repository_target_not_allowed');
      if (!repositoryAnalyzer) throw new HttpError(503, 'repository_sandbox_unavailable');
      if (profile !== 'full') throw new HttpError(422, 'repository_paid_scan_required');
    }
    if (profile === 'full' && payments && !fullAllowlist.includes(web ? new URL(resource).hostname : resource)) throw new HttpError(403, 'full_target_not_allowed');
    return { target, resource, repository };
  };
  const performScan = async (principal, { resource: input, profile = 'basic', payment }, { source, onPayment, resourceUrl, door } = {}) => {
    requireScope(principal, 'analysis:create');
    const { target, resource, repository } = admit({ resource: input, profile });
    if (profile === 'basic') {
      const envelope = await makeReport(principal, resource, source);
      await reports.put(principal.user.id, envelope, source);
      return envelope;
    }
    if (!payments) throw new HttpError(422, 'paid_scans_not_implemented');
    await payments.refresh?.();
    await specialistAnalyzer?.check?.(target.type, door);
    if (!payment) {
      const error = new HttpError(402, 'payment_required');
      error.paymentRequired = hostedCheckout ? payments.required(resourceUrl, resource) :
        repository ? payments.requiredFor(resourceUrl, resource) : payments.required;
      throw error;
    }
    if (repository && payment.resource?.url !== resourceUrl) throw new HttpError(402, 'invalid_payment_resource');
    if (principal.kind === 'session' && accounts.ownsWallet) {
      const payer = payments.inspect?.(payment, resourceUrl)?.payer;
      if (payer && !await accounts.ownsWallet(principal.user.id, payer)) throw new HttpError(403, 'payer_wallet_not_linked');
    }
    if (hostedCheckout) {
      try {
        const result = await hostedCheckout({ principal, resource, resourceUrl, source, payment, sign: report => signer.sign(report), prepareReport: async () => {
          const specialist = specialistAnalyzer ? await specialistAnalyzer({ type: target.type }) : undefined;
          const report = await prepareReport(principal, resource, source);
          if (specialist) report.specialist = specialist;
          if (report.checks.every(check => ['not_observed', 'not_applicable'].includes(check.status))) throw new HttpError(422, 'scan_has_no_observations');
          return evaluator ? evaluator(report, { scanner }) : report;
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
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, body) => { res.setHeader('Content-Type', 'application/json'); res.writeHead(status); res.end(JSON.stringify(body)); };
    try {
      const host = req.headers.host?.split(':')[0];
      const hostedOrigin = hostedOrigins.find(origin => origin.host === req.headers.host);
      const secure = Boolean(hostedOrigins.length || req.socket.encrypted);
      const expectedOrigin = hostedOrigin?.origin ?? `${secure ? 'https' : 'http'}://${req.headers.host}`;
      if (hostedOrigins.length ? !hostedOrigin : !['localhost', '127.0.0.1'].includes(host)) return send(403, { error: 'host_not_allowed' });
      if (req.headers.origin !== undefined && req.headers.origin !== expectedOrigin) return send(403, { error: 'cross_origin_request_denied' });
      const address = hostedOrigin ? req.headers['x-vercel-forwarded-for'] ?? req.socket.remoteAddress : req.socket.remoteAddress;
      const url = new URL(req.url, 'http://localhost'), path = url.pathname;
      if (req.method === 'GET' && path === '/health') {
        const offer = hostedCheckout ? await Promise.resolve(payments.refresh?.()).then(() => payments.offer, () => null) : null;
        return send(200, { status: 'ok', mode: hostedOrigins.length ? 'hosted-preview' : 'local', signingKeyFingerprint: signer.fingerprint, pqSigningKeyFingerprint: signer.pqFingerprint, authentication: 'access-key-256', payments: payments?.mode ?? (payments ? 'local-x402' : 'disabled'),
          ...(evaluator ? { sellerModel: evaluator.model } : {}),
          ...(offer ? { checkout: { network: offer.network, asset: offer.asset, recipient: offer.payTo, recipientSource: payments.recipientSource ?? 'operator-configured', amount: offer.amount, targets: fullAllowlist } } : {}) });
      }
      if (agentProfile && req.method === 'GET' && ['/api/agent', '/api/agent/card', '/.well-known/agent-card.json'].includes(path)) {
        await limit(`${address}:agent-profile`, 60);
        let profile;
        try { profile = await agentProfile({ origin: expectedOrigin }); } catch { throw new HttpError(503, 'agent_profile_unavailable'); }
        return send(200, path === '/api/agent' ? profile.proof : profile.card);
      }
      if (req.method === 'POST' && ['/auth/register', '/auth/login', '/auth/recover'].includes(path)) {
        await limit(`${address}:login`, 20);
        const input = await jsonBody(req);
        if (path !== '/auth/login') {
          const result = path === '/auth/register' ? await accounts.register(input) : await accounts.recover(input.recoveryKey);
          res.setHeader('Set-Cookie', sessionCookie('', secure));
          return send(200, result);
        }
        const result = await accounts.login(input.accessKey);
        res.setHeader('Set-Cookie', sessionCookie(result.session, secure));
        return send(200, { user: result.user });
      }
      if (req.method === 'POST' && path === '/auth/device/start') {
        await limit(`${address}:device-start`, 10);
        return send(200, await accounts.startDevice((await jsonBody(req)).name));
      }
      if (req.method === 'POST' && path === '/auth/device/token') {
        await limit(`${address}:device-poll`, 100);
        return send(200, await accounts.pollDevice((await jsonBody(req)).deviceCode));
      }
      if (accounts.walletSignIn && req.method === 'POST' && ['/auth/wallet/challenge', '/auth/wallet/verify', '/auth/wallet/link'].includes(path)) {
        await limit(`${address}:wallet`, 30);
        const input = await jsonBody(req);
        const linking = path === '/auth/wallet/link' || (path === '/auth/wallet/challenge' && input.purpose === 'link');
        const account = linking ? await accounts.authenticate({ cookie: req.headers.cookie }) : null;
        if (linking && !account) throw new HttpError(401, 'authentication_required');
        const purpose = linking ? 'link' : 'signin', userId = account?.user.id ?? null;
        if (path === '/auth/wallet/challenge') {
          if (!['signin', 'link'].includes(input.purpose) || typeof input.address !== 'string' || !isAddress(input.address, { strict: false })) throw new HttpError(422, 'invalid_wallet_request');
          const expiresAt = Date.now() + 600_000;
          const message = createSiweMessage({ domain: new URL(expectedOrigin).host, address: getAddress(input.address), uri: expectedOrigin, version: '1', chainId: WALLET_CHAIN_ID,
            statement: linking ? 'Link this wallet to my Q-Squad account.' : 'Sign in to Q-Squad.', nonce: generateSiweNonce(), issuedAt: new Date(), expirationTime: new Date(expiresAt) });
          await accounts.walletChallenge({ message, wallet: input.address.toLowerCase(), purpose, userId, expiresAt });
          return send(200, { message, expiresAt: new Date(expiresAt).toISOString() });
        }
        const wallet = await walletProof(input, expectedOrigin, purpose, userId);
        if (linking) return send(200, await accounts.linkWallet(userId, wallet));
        const result = await accounts.walletSignIn(wallet);
        res.setHeader('Set-Cookie', sessionCookie(result.session, secure));
        return send(200, { user: result.user, wallet: result.wallet });
      }
      const door = /^\/mcp\/([a-z0-9-]{1,32})$/.exec(path)?.[1];
      if (door !== undefined) {
        if (!specialistAnalyzer?.door) throw new HttpError(404, 'specialist_not_listed');
        await specialistAnalyzer.door(door);
      }
      const mcpDoor = path === '/mcp' || door !== undefined;
      const principal = await accounts.authenticate({ authorization: req.headers.authorization, cookie: req.headers.cookie });
      if (!principal && hostedCheckout && !req.headers.authorization && !req.headers.cookie && (mcpDoor || (req.method === 'POST' && path === '/scan'))) {
        await limit(`${address}:pay-per-report`, 40);
        const scanAsPayer = async (input, options) => {
          if (input.profile !== 'full') throw new HttpError(401, 'authentication_required');
          admit(input);
          let buyer = { kind: 'wallet', user: { id: null }, scopes: [] };
          if (input.payment) {
            await payments.refresh?.();
            const authorization = payments.inspect(input.payment, options.resourceUrl);
            if (authorization) buyer = { ...buyer, user: await accounts.walletUser(authorization.payer) };
          }
          return performScan(buyer, input, options);
        };
        if (mcpDoor) {
          return await handleMcp(req, res, {
            scan: (input, onPayment) => scanAsPayer(input, { source: 'mcp', onPayment, resourceUrl: 'mcp://tool/analyze_resource', door }),
            repositoryTarget: repositoryAnalyzer ? repositoryTarget : undefined,
            backupTargets: BACKUP_DEMO_TARGETS.filter(target => fullAllowlist.includes(target)),
          });
        }
        const input = await jsonBody(req);
        const header = req.headers['payment-signature'];
        const payment = header ? JSON.parse(Buffer.from(header, 'base64').toString('utf8')) : undefined;
        return send(200, await scanAsPayer({ resource: input.resource, profile: input.profile, payment }, {
          source: 'api', resourceUrl: `${expectedOrigin}/scan`, onPayment: receipt => res.setHeader('PAYMENT-RESPONSE', Buffer.from(JSON.stringify(receipt)).toString('base64')),
        }));
      }
      if (!principal) { res.setHeader('WWW-Authenticate', 'Bearer realm="q-squad"'); return send(401, { error: 'authentication_required' }); }
      if (req.method === 'GET' && path === '/auth/me') return send(200, { user: principal.user, credential: principal.kind, ...(accounts.wallets ? { wallets: await accounts.wallets(principal.user.id) } : {}) });
      if (req.method === 'POST' && path === '/auth/logout') {
        sessionOnly(principal); await accounts.logout(principal);
        res.setHeader('Set-Cookie', sessionCookie('', secure));
        return send(200, { signedOut: true });
      }
      if (req.method === 'POST' && path === '/auth/keys/rotate') {
        sessionOnly(principal);
        await limit(`${principal.user.id}:key-rotation`, 5);
        const result = await accounts.rotateKeys(principal.user.id, (await jsonBody(req)).accessKey);
        res.setHeader('Set-Cookie', sessionCookie('', secure));
        return send(200, result);
      }
      if (path.startsWith('/auth/device/')) {
        sessionOnly(principal);
        await limit(`${principal.user.id}:device-approval`, 20);
        if (req.method === 'GET' && path === '/auth/device/info') return send(200, await accounts.deviceInfo(url.searchParams.get('code')));
        if (req.method === 'POST' && path === '/auth/device/approve') return send(200, await accounts.approveDevice(principal.user.id, (await jsonBody(req)).userCode));
      }
      if (path === '/api/agents' || path.startsWith('/api/agents/')) {
        sessionOnly(principal);
        if (req.method === 'GET' && path === '/api/agents') return send(200, { items: await accounts.listTokens(principal.user.id) });
        if (req.method === 'POST' && path === '/api/agents') {
          await limit(`${principal.user.id}:agent-token`, 10);
          const input = await jsonBody(req);
          return send(200, await accounts.createToken(principal.user.id, input.name, input.scopes));
        }
        if (req.method === 'DELETE' && /^\/api\/agents\/[0-9a-f-]{36}$/.test(path)) {
          const revoked = await accounts.revokeToken(principal.user.id, path.split('/').at(-1));
          return send(revoked ? 200 : 404, revoked ? { revoked: true } : { error: 'agent_not_found' });
        }
      }
      if (req.method === 'GET' && path === '/api/reports') {
        requireScope(principal, 'reports:read');
        return send(200, await reports.list(await owner(principal), {
        limit: Number(url.searchParams.get('limit') ?? 25), cursor: url.searchParams.get('cursor'),
        }));
      }
      if (mcpDoor) {
        if (principal.kind !== 'agent') throw new HttpError(403, 'agent_credential_required');
        return await handleMcp(req, res, {
          scan: (input, onPayment) => {
            if (input.profile === 'full' && !hostedCheckout && !(repositoryAnalyzer && input.resource.startsWith('repo:'))) {
              throw new HttpError(422, 'full_scan_requires_paid_http_client');
            }
            return performScan(principal, input, { source: 'mcp', onPayment, resourceUrl: 'mcp://tool/analyze_resource', door });
          },
          repositoryTarget: repositoryAnalyzer ? repositoryTarget : undefined,
          backupTargets: BACKUP_DEMO_TARGETS.filter(target => fullAllowlist.includes(target)),
          getReport: async id => { requireScope(principal, 'reports:read'); return reports.get(await owner(principal), id); },
          listReports: async options => { requireScope(principal, 'reports:read'); return reports.list(await owner(principal), options); },
          verify: envelope => verifyReport(envelope, { trustedFingerprint: signer.fingerprint, trustedPqFingerprint: signer.pqFingerprint }),
        });
      }
      if (req.method === 'POST' && path === '/scan') {
        const input = await jsonBody(req);
        const header = req.headers['payment-signature'];
        const payment = header ? JSON.parse(Buffer.from(header, 'base64').toString('utf8')) : undefined;
        const source = principal.kind === 'session' ? 'web' : ['mcp', 'cli', 'sdk'].includes(req.headers['x-pq-client']) ? req.headers['x-pq-client'] : 'api';
        return send(200, await performScan(principal, { resource: input.resource, profile: input.profile, payment }, {
          source, resourceUrl: `${expectedOrigin}/scan`, onPayment: receipt => res.setHeader('PAYMENT-RESPONSE', Buffer.from(JSON.stringify(receipt)).toString('base64')),
        }));
      }
      const match = /^\/r\/([0-9a-f-]{36})\.json$/.exec(path);
      if (req.method === 'GET' && match) {
        requireScope(principal, 'reports:read');
        const report = await reports.get(await owner(principal), match[1]);
        return send(report ? 200 : 404, report ?? { error: 'report_not_found' });
      }
      return send(404, { error: 'not_found' });
    } catch (error) {
      if (res.headersSent) return res.end();
      if (error.paymentRequired) {
        res.setHeader('PAYMENT-REQUIRED', Buffer.from(JSON.stringify(error.paymentRequired)).toString('base64'));
        return send(error.status, error.paymentRequired);
      }
      return send(error instanceof HttpError ? error.status : 400, { error: error instanceof HttpError ? error.message : 'invalid_request' });
    }
  });
  if (!accountStore) server.once('close', () => accounts.close());
  return server;
}
