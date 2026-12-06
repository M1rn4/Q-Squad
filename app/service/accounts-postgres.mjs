import { randomBytes, randomUUID } from 'node:crypto';
import { getAddress } from 'viem';
import { walletAccountId } from '../../payments/wallet-account.mjs';
import { hashSecret as hash, createSecret as secret, validSecret, HttpError, agentName, agentScopes } from './auth-secrets.mjs';

export function createPostgresAccounts({ database, now = Date.now }) {
  const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];
  const user = (db, id) => one(db, 'SELECT id,created_at AS "createdAt" FROM pq_users WHERE id=$1', [id]);
  const lock = (db, id) => one(db, 'SELECT id FROM pq_users WHERE id=$1 FOR UPDATE', [id]);
  const issue = () => ({ accessKey: secret('pqk'), recoveryKey: secret('pqr') });
  const walletsOf = async (db, id) => (await db.query('SELECT address FROM pq_wallets WHERE user_id=$1 ORDER BY created_at,address', [id])).rows.map(row => getAddress(row.address));
  const claim = async (db, id) => {
    for (const wallet of await walletsOf(db, id)) {
      const own = walletAccountId(wallet);
      if (own !== id) await db.query('UPDATE pq_reports SET user_id=$1 WHERE user_id=$2', [id, own]);
    }
  };
  const session = async (db, id) => {
    const value = secret('pqs');
    await db.query('INSERT INTO pq_sessions VALUES ($1,$2,$3)', [hash(value), id, now() + 12 * 3600_000]);
    return { user: await user(db, id), session: value };
  };
  const replace = async (db, id) => {
    const keys = issue();
    await db.query('UPDATE pq_account_keys SET access_hash=$1,recovery_hash=$2,updated_at=$3 WHERE user_id=$4', [hash(keys.accessKey), hash(keys.recoveryKey), now(), id]);
    await db.query('DELETE FROM pq_sessions WHERE user_id=$1', [id]);
    await db.query('UPDATE pq_agent_tokens SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL', [now(), id]);
    await db.query('DELETE FROM pq_device_requests WHERE user_id=$1', [id]);
    return { user: await user(db, id), ...keys };
  };
  const token = async (db, id, inputName, inputScopes) => {
    const name = agentName(inputName), scopes = agentScopes(inputScopes);
    await lock(db, id);
    const count = await one(db, 'SELECT count(*) AS n FROM pq_agent_tokens WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>$2', [id, now()]);
    if (Number(count.n) >= 20) throw new HttpError(409, 'agent_limit_reached');
    const value = secret('pqa'), tokenId = randomUUID(), createdAt = now(), expiresAt = now() + 30 * 86400_000;
    await db.query('INSERT INTO pq_agent_tokens (id,user_id,secret_hash,name,created_at,expires_at,scopes_json) VALUES ($1,$2,$3,$4,$5,$6,$7)', [tokenId, id, hash(value), name, createdAt, expiresAt, JSON.stringify(scopes)]);
    return { id: tokenId, name, token: value, createdAt, expiresAt, scopes };
  };
  return {
    database,
    async limit(key, maximum) {
      const time = now();
      const row = await one(database, `INSERT INTO pq_rate_limits VALUES ($1,1,$2)
        ON CONFLICT (key) DO UPDATE SET hits=CASE WHEN pq_rate_limits.expires_at <= $3 THEN 1 ELSE pq_rate_limits.hits+1 END,
        expires_at=CASE WHEN pq_rate_limits.expires_at <= $3 THEN $2 ELSE pq_rate_limits.expires_at END RETURNING hits`, [hash(key), time + 60_000, time]);
      if (row.hits > maximum) throw new HttpError(429, 'too_many_attempts');
    },
    async register(input = {}) {
      if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).length) throw new HttpError(400, 'generated_credentials_required');
      return database.transaction(async db => {
        const id = randomUUID(), keys = issue();
        await db.query('INSERT INTO pq_users VALUES ($1,$2)', [id, now()]);
        await db.query('INSERT INTO pq_account_keys VALUES ($1,$2,$3,$4)', [id, hash(keys.accessKey), hash(keys.recoveryKey), now()]);
        return { user: await user(db, id), ...keys };
      });
    },
    async walletUser(address) {
      const id = walletAccountId(address);
      await database.query('INSERT INTO pq_users VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, now()]);
      return { id, wallet: address };
    },
    async walletChallenge({ message, wallet, purpose, userId, expiresAt }) {
      await database.query('DELETE FROM pq_wallet_challenges WHERE expires_at<=$1', [now()]);
      await database.query('INSERT INTO pq_wallet_challenges VALUES ($1,$2,$3,$4,$5)', [hash(message), wallet, purpose, userId, expiresAt]);
    },
    consumeWalletChallenge: message => one(database, 'DELETE FROM pq_wallet_challenges WHERE message_hash=$1 AND expires_at>$2 RETURNING address,purpose,user_id AS "userId"', [hash(message), now()]),
    async walletSignIn(wallet) {
      const own = walletAccountId(wallet);
      return database.transaction(async db => {
        await db.query('INSERT INTO pq_users VALUES ($1,$2) ON CONFLICT DO NOTHING', [own, now()]);
        await db.query('INSERT INTO pq_wallets VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [wallet, own, now()]);
        const { user_id: id } = await one(db, 'SELECT user_id FROM pq_wallets WHERE address=$1', [wallet]);
        await claim(db, id);
        return { ...await session(db, id), wallet: getAddress(wallet) };
      });
    },
    async linkWallet(id, wallet) {
      const own = walletAccountId(wallet);
      return database.transaction(async db => {
        await lock(db, id);
        const row = await one(db, 'SELECT user_id FROM pq_wallets WHERE address=$1 FOR UPDATE', [wallet]);
        if (row && ![id, own].includes(row.user_id)) throw new HttpError(409, 'wallet_linked_to_another_account');
        if (own !== id) {
          if (await one(db, 'SELECT id FROM pq_agent_tokens WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>$2 LIMIT 1', [own, now()])) throw new HttpError(409, 'wallet_account_has_connected_agents');
          await db.query('UPDATE pq_wallets SET user_id=$1 WHERE user_id=$2', [id, own]);
          await db.query('DELETE FROM pq_sessions WHERE user_id=$1', [own]);
        }
        await db.query('INSERT INTO pq_wallets VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [wallet, id, now()]);
        await claim(db, id);
        return { wallets: await walletsOf(db, id) };
      });
    },
    wallets: id => walletsOf(database, id),
    claimWalletAnalyses: id => claim(database, id),
    async ownsWallet(id, wallet) {
      return Boolean(await one(database, 'SELECT address FROM pq_wallets WHERE address=$1 AND user_id=$2', [wallet.toLowerCase(), id]));
    },
    async login(accessKey) {
      if (!validSecret(accessKey, 'pqk')) throw new HttpError(401, 'invalid_credentials');
      return database.transaction(async db => {
        const row = await one(db, 'SELECT user_id FROM pq_account_keys WHERE access_hash=$1', [hash(accessKey)]);
        if (!row) throw new HttpError(401, 'invalid_credentials');
        await lock(db, row.user_id);
        if (!await one(db, 'SELECT user_id FROM pq_account_keys WHERE access_hash=$1 AND user_id=$2', [hash(accessKey), row.user_id])) throw new HttpError(401, 'invalid_credentials');
        return session(db, row.user_id);
      });
    },
    async recover(recoveryKey) {
      if (!validSecret(recoveryKey, 'pqr')) throw new HttpError(401, 'invalid_credentials');
      return database.transaction(async db => {
        const row = await one(db, 'SELECT user_id FROM pq_account_keys WHERE recovery_hash=$1', [hash(recoveryKey)]);
        if (!row) throw new HttpError(401, 'invalid_credentials');
        await lock(db, row.user_id);
        if (!await one(db, 'SELECT user_id FROM pq_account_keys WHERE recovery_hash=$1 AND user_id=$2 FOR UPDATE', [hash(recoveryKey), row.user_id])) throw new HttpError(401, 'invalid_credentials');
        return replace(db, row.user_id);
      });
    },
    async rotateKeys(id, accessKey) {
      if (!validSecret(accessKey, 'pqk')) throw new HttpError(401, 'invalid_credentials');
      return database.transaction(async db => {
        await lock(db, id);
        if (!await one(db, 'SELECT user_id FROM pq_account_keys WHERE user_id=$1 AND access_hash=$2 FOR UPDATE', [id, hash(accessKey)])) throw new HttpError(401, 'invalid_credentials');
        return replace(db, id);
      });
    },
    async authenticate({ authorization, cookie }) {
      if (authorization !== undefined) {
        if (typeof authorization !== 'string' || !/^Bearer pqa_[A-Za-z0-9_-]{43}$/.test(authorization)) return null;
        const row = await one(database, `UPDATE pq_agent_tokens SET last_used_at=$1 WHERE secret_hash=$2 AND revoked_at IS NULL AND expires_at>$1 RETURNING id,user_id,scopes_json`, [now(), hash(authorization.slice(7))]);
        return row ? { user: await user(database, row.user_id), kind: 'agent', tokenId: row.id, scopes: JSON.parse(row.scopes_json) } : null;
      }
      const value = typeof cookie === 'string' ? cookie.split(';').map(part => part.trim()).find(part => part.startsWith('pq_session='))?.slice(11) : null;
      if (!validSecret(value, 'pqs')) return null;
      const row = await one(database, 'SELECT user_id FROM pq_sessions WHERE secret_hash=$1 AND expires_at>$2', [hash(value), now()]);
      return row ? { user: await user(database, row.user_id), kind: 'session', sessionHash: hash(value) } : null;
    },
    async logout(principal) { if (principal?.sessionHash) await database.query('DELETE FROM pq_sessions WHERE secret_hash=$1', [principal.sessionHash]); },
    createToken: (id, name, scopes) => database.transaction(db => token(db, id, name, scopes)),
    async listTokens(id) {
      const result = await database.query(`SELECT id,name,created_at AS "createdAt",expires_at AS "expiresAt",last_used_at AS "lastUsedAt",scopes_json FROM pq_agent_tokens WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>$2 ORDER BY created_at DESC`, [id, now()]);
      return result.rows.map(({ scopes_json, ...row }) => ({ ...row, scopes: JSON.parse(scopes_json) }));
    },
    async revokeToken(id, tokenId) {
      return Boolean(await one(database, 'UPDATE pq_agent_tokens SET revoked_at=$1 WHERE user_id=$2 AND id=$3 AND revoked_at IS NULL RETURNING id', [now(), id, tokenId]));
    },
    async startDevice(inputName = 'MCP client') {
      const name = agentName(inputName), deviceCode = secret('pqd'), userCode = randomBytes(5).toString('hex').toUpperCase(), expiresAt = now() + 600_000;
      await database.query('INSERT INTO pq_device_requests (device_hash,user_code_hash,name,expires_at) VALUES ($1,$2,$3,$4)', [hash(deviceCode), hash(userCode), name, expiresAt]);
      return { deviceCode, userCode, expiresAt, interval: 3 };
    },
    async deviceInfo(userCode) {
      if (typeof userCode !== 'string' || !/^[A-F0-9]{10}$/.test(userCode)) throw new HttpError(400, 'invalid_connection_code');
      const row = await one(database, 'SELECT name,expires_at,user_id FROM pq_device_requests WHERE user_code_hash=$1 AND expires_at>$2 AND consumed_at IS NULL', [hash(userCode), now()]);
      if (!row) throw new HttpError(404, 'connection_code_expired');
      return { name: row.name, expiresAt: row.expires_at, approved: Boolean(row.user_id) };
    },
    async approveDevice(id, userCode) {
      if (typeof userCode !== 'string' || !/^[A-F0-9]{10}$/.test(userCode)) throw new HttpError(400, 'invalid_connection_code');
      return database.transaction(async db => {
        await lock(db, id);
        const row = await one(db, 'UPDATE pq_device_requests SET user_id=$1 WHERE user_code_hash=$2 AND user_id IS NULL AND consumed_at IS NULL AND expires_at>$3 RETURNING device_hash', [id, hash(userCode), now()]);
        if (!row) throw new HttpError(409, 'connection_not_available');
        return { approved: true };
      });
    },
    async pollDevice(deviceCode) {
      if (!validSecret(deviceCode, 'pqd')) throw new HttpError(400, 'invalid_device_code');
      return database.transaction(async db => {
        const find = () => one(db, 'SELECT * FROM pq_device_requests WHERE device_hash=$1 AND expires_at>$2 AND consumed_at IS NULL', [hash(deviceCode), now()]);
        let row = await find();
        if (!row) throw new HttpError(410, 'connection_code_expired');
        if (!row.user_id) return { status: 'pending' };
        await lock(db, row.user_id);
        row = await one(db, 'SELECT * FROM pq_device_requests WHERE device_hash=$1 AND expires_at>$2 AND consumed_at IS NULL FOR UPDATE', [hash(deviceCode), now()]);
        if (!row) throw new HttpError(410, 'connection_code_expired');
        const issued = await token(db, row.user_id, row.name);
        await db.query('UPDATE pq_device_requests SET consumed_at=$1 WHERE device_hash=$2', [now(), hash(deviceCode)]);
        return { status: 'approved', ...issued, user: await user(db, row.user_id) };
      });
    },
  };
}
