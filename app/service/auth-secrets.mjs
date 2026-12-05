import { randomBytes, createHash } from 'node:crypto';
export const hashSecret = value => createHash('sha256').update(value).digest('hex');
export const createSecret = prefix => `${prefix}_${randomBytes(32).toString('base64url')}`;
export const validSecret = (value, prefix) => typeof value === 'string' && new RegExp(`^${prefix}_[A-Za-z0-9_-]{43}$`).test(value);
export const AGENT_SCOPES = Object.freeze(['analysis:create', 'reports:read']);
export class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
export function agentName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw new HttpError(400, 'invalid_agent_name');
  return name;
}
export function agentScopes(scopes = [...AGENT_SCOPES]) {
  if (!Array.isArray(scopes) || !scopes.length || new Set(scopes).size !== scopes.length || scopes.some(scope => !AGENT_SCOPES.includes(scope))) throw new HttpError(400, 'invalid_scopes');
  return scopes;
}
