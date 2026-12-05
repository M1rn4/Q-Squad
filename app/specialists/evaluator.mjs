import Anthropic from '@anthropic-ai/sdk';
import { HttpError } from '../service/auth-secrets.mjs';
import { inspectCertificateKey } from './web.mjs';
import { compareBackupSamples } from './backup.mjs';
import { addRecommendation } from './recommendations.mjs';

const input = {
  type: 'object', additionalProperties: false, required: ['reason'],
  properties: { reason: { type: 'string', description: 'One plain sentence that refers to the observations. It is recorded in the signed analysis and shown to the buyer.' } },
};
const skip = { name: 'no_extra_check', strict: true, input_schema: input,
  description: 'Deliver the analysis with the base checks only. Use it when the extra check cannot run on this target or would not change what the buyer should do.' };
const rule = 'Decide one thing: whether to run your one extra check before the analysis is signed and delivered. Run it when its result would give the buyer something to act on that the base checks do not already show. Skip it when it cannot run on this target or would only repeat what is known. Reply with exactly one tool call and no other text.';

const sellers = {
  web: {
    checkId: 'web.tls.v13',
    system: `You are the web specialist of Q-Squad. Q-Squad sells signed post-quantum analyses, and a buyer has paid you to analyse one public HTTPS endpoint. The message holds the target and the results of the base checks: TLS 1.3, the X25519MLKEM768 hybrid key exchange, the TLS 1.2 fallback and HSTS. ${rule}`,
    tool: { name: 'inspect_certificate_key', strict: true, input_schema: input,
      description: 'Opens one TLS connection to the target and reads the certificate the server presents: public key algorithm, size or curve, signature algorithm, issuer and expiry. It shows whether the server still proves its identity with a classical key. It needs the endpoint to complete a TLS handshake.' },
    run: (report, { scanner } = {}) => inspectCertificateKey(report.resource.value, scanner),
  },
  backup: {
    checkId: 'backup.age.key_wrapping',
    system: `You are the backup specialist of Q-Squad. Q-Squad sells signed post-quantum analyses, and a buyer has paid you to analyse one registered encrypted backup in the age format. The message holds the target and the result of the base check, which reads how the header wraps the file key for each recipient. ${rule}`,
    tool: { name: 'compare_backup_copies', strict: true, input_schema: input,
      description: 'Reads the headers of every registered copy of this backup and returns them side by side: recipient types, how the file key is wrapped, header size and SHA-256. It shows whether a copy with weaker or stronger key wrapping exists next to the one that was bought.' },
    run: report => compareBackupSamples(report.resource.value),
  },
};

const fail = code => new HttpError(503, code);
const clean = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 400) : '';

export function createEvaluator({ apiKey, model = 'claude-opus-5-5', client = new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1 }) }) {
  const evaluate = async (report, context) => {
    const seller = sellers[report.resource.type];
    if (!seller) return report;
    const checks = report.checks.filter(check => check.reason !== 'not_implemented')
      .map(({ id, status, reason, evidence }) => ({ id, status, reason, ...(evidence ? { evidence } : {}) }));
    let response;
    try {
      response = await client.beta.messages.create({
        model, max_tokens: 4000, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default', output_config: { effort: 'low' },
        system: seller.system, tools: [seller.tool, skip], tool_choice: { type: 'auto', disable_parallel_tool_use: true },
        messages: [{ role: 'user', content: JSON.stringify({ target: report.resource, checks }) }],
      });
    } catch (error) {
      if (!(error instanceof Anthropic.APIError)) throw error;
      console.error('seller_model', JSON.stringify({ status: error.status ?? null, type: error.name }));
      throw fail('seller_model_unavailable');
    }
    if (response.stop_reason === 'refusal') throw fail('seller_model_declined');
    const calls = response.content.filter(block => block.type === 'tool_use');
    const [call] = calls;
    const reason = clean(call ? call.input?.reason : response.content.filter(block => block.type === 'text').map(block => block.text).join(' '));
    if (calls.length > 1 || !reason || (call && ![seller.tool.name, skip.name].includes(call.name))) throw fail('seller_model_decision_invalid');
    const check = call?.name === seller.tool.name ? call.name : null;
    report.evaluation = { specialty: report.resource.type, model: response.model, decision: { check, reason } };
    if (!check) return report;
    try {
      report.evaluation.result = await seller.run(report, context);
    } catch {
      report.evaluation.result = { reason: 'extra_check_not_observed' };
      return report;
    }
    report.recommendations = addRecommendation(report.recommendations,
      { target: report.resource, checkId: seller.checkId, reason: report.evaluation.result.reason, source: check });
    return report;
  };
  evaluate.model = model;
  return evaluate;
}
