import { DatabaseSync } from 'node:sqlite';
import { walletAccountId } from '../../payments/wallet-account.mjs';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { hashSecret as hash, createSecret as secret, validSecret, AGENT_SCOPES, HttpError } from './auth-secrets.mjs';
export { AGENT_SCOPES, HttpError } from './auth-secrets.mjs';

export function createAccounts({ directory, now = Date.now } = {}) {
  if (directory) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = directory ? join(directory, 'accounts.sqlite') : ':memory:';
  const database = new DatabaseSync(file);
  if (directory) chmodSync(file, 0o600);
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_keys (
      user_id TEXT PRIMARY KEY REFERENCES users(id), access_hash TEXT UNIQUE NOT NULL,
      recovery_hash TEXT UNIQUE NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      secret_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_tokens (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), secret_hash TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      last_used_at INTEGER, revoked_at INTEGER, scopes_json TEXT NOT NULL DEFAULT '["analysis:create","reports:read"]'
    );
    CREATE TABLE IF NOT EXISTS device_requests (
      device_hash TEXT PRIMARY KEY, user_code_hash TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      expires_at INTEGER NOT NULL, user_id TEXT REFERENCES users(id), consumed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
      source TEXT NOT NULL, envelope_json TEXT NOT NULL, requester_connection_id TEXT
    );
    CREATE INDEX IF NOT EXISTS reports_by_owner ON reports(user_id, created_at DESC, id DESC);
  `);
  const getUser = id => database.prepare('SELECT id, created_at AS createdAt FROM users WHERE id = ?').get(id);
  const credentials = () => ({ accessKey: secret('pqk'), recoveryKey: secret('pqr') });
  const createSession = user => {
    const value = secret('pqs');
    database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
    database.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash(value), user.id, now() + 12 * 3600_000);
    return { user, session: value };
  };
  const replaceKeys = userId => {
    const keys = credentials();
    database.prepare('UPDATE account_keys SET access_hash = ?, recovery_hash = ?, updated_at = ? WHERE user_id = ?')
      .run(hash(keys.accessKey), hash(keys.recoveryKey), now(), userId);
    database.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    database.prepare('UPDATE agent_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now(), userId);
    database.prepare('DELETE FROM device_requests WHERE user_id = ?').run(userId);
    return { user: getUser(userId), ...keys };
  };
  const createToken = (userId, inputName, scopes = [...AGENT_SCOPES]) => {
    if (!Array.isArray(scopes) || !scopes.length || new Set(scopes).size !== scopes.length || scopes.some(scope => !AGENT_SCOPES.includes(scope))) throw new HttpError(400, 'invalid_scopes');
    const name = typeof inputName === 'string' ? inputName.trim() : '';
    if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw new HttpError(400, 'invalid_agent_name');
    const active = database.prepare('SELECT count(*) AS count FROM agent_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?').get(userId, now()).count;
    if (active >= 20) throw new HttpError(409, 'agent_limit_reached');
    const token = secret('pqa');
    const id = randomUUID(), createdAt = now(), expiresAt = now() + 30 * 86400_000;
    database.prepare('INSERT INTO agent_tokens (id,user_id,secret_hash,name,created_at,expires_at,scopes_json) VALUES (?,?,?,?,?,?,?)')
      .run(id, userId, hash(token), name, createdAt, expiresAt, JSON.stringify(scopes));
    return { id, name, token, createdAt, expiresAt, scopes };
  };
  const findDevice = (field, value) => database.prepare(`SELECT * FROM device_requests WHERE ${field} = ? AND expires_at > ? AND consumed_at IS NULL`).get(hash(value), now());
  return {
    database,
    close: () => database.close(),
    walletUser(address) {
      const id = walletAccountId(address);
      database.prepare('INSERT OR IGNORE INTO users (id, created_at) VALUES (?,?)').run(id, now());
      return { id, wallet: address };
    },
    register(input = {}) {
      if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).length) throw new HttpError(400, 'generated_credentials_required');
      const id = randomUUID(), keys = credentials();
      database.exec('BEGIN IMMEDIATE');
      try {
        database.prepare('INSERT INTO users (id, created_at) VALUES (?,?)').run(id, now());
        database.prepare('INSERT INTO account_keys VALUES (?,?,?,?)').run(id, hash(keys.accessKey), hash(keys.recoveryKey), now());
        database.exec('COMMIT');
        return { user: getUser(id), ...keys };
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    },
    login(accessKey) {
      if (!validSecret(accessKey, 'pqk')) throw new HttpError(401, 'invalid_credentials');
      const row = database.prepare('SELECT user_id FROM account_keys WHERE access_hash = ?').get(hash(accessKey));
      if (!row) throw new HttpError(401, 'invalid_credentials');
      return createSession(getUser(row.user_id));
    },
    recover(recoveryKey) {
      if (!validSecret(recoveryKey, 'pqr')) throw new HttpError(401, 'invalid_credentials');
      database.exec('BEGIN IMMEDIATE');
      try {
        const row = database.prepare('SELECT user_id FROM account_keys WHERE recovery_hash = ?').get(hash(recoveryKey));
        if (!row) throw new HttpError(401, 'invalid_credentials');
        const result = replaceKeys(row.user_id);
        database.exec('COMMIT');
        return result;
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    },
  };
}
