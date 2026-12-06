import pg from 'pg';

export function createPostgresDatabase(connectionString) {
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('invalid_database_url');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    if (['disable', 'no-verify'].includes(url.searchParams.get('sslmode'))) throw new Error('verified_database_tls_required');
    url.searchParams.set('sslmode', 'verify-full');
  }
  const pool = new pg.Pool({ connectionString: url.href, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
  pool.on('error', () => console.error('postgres_idle_connection_error'));
  return {
    query: (sql, params) => pool.query(sql, params),
    async transaction(action) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await action(client);
        await client.query('COMMIT');
        return result;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
    close: () => pool.end(),
  };
}

export const POSTGRES_SCHEMA = `
CREATE TABLE IF NOT EXISTS pq_users (id UUID PRIMARY KEY, created_at DOUBLE PRECISION NOT NULL);
CREATE TABLE IF NOT EXISTS pq_account_keys (
 user_id UUID PRIMARY KEY REFERENCES pq_users(id), access_hash TEXT UNIQUE NOT NULL,
 recovery_hash TEXT UNIQUE NOT NULL, updated_at DOUBLE PRECISION NOT NULL
);
CREATE TABLE IF NOT EXISTS pq_sessions (
 secret_hash TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES pq_users(id), expires_at DOUBLE PRECISION NOT NULL
);
CREATE TABLE IF NOT EXISTS pq_agent_tokens (
 id UUID PRIMARY KEY, user_id UUID NOT NULL REFERENCES pq_users(id), secret_hash TEXT UNIQUE NOT NULL,
 name TEXT NOT NULL, created_at DOUBLE PRECISION NOT NULL, expires_at DOUBLE PRECISION NOT NULL,
 last_used_at DOUBLE PRECISION, revoked_at DOUBLE PRECISION, scopes_json TEXT NOT NULL,
 UNIQUE(id,user_id)
);
CREATE TABLE IF NOT EXISTS pq_device_requests (
 device_hash TEXT PRIMARY KEY, user_code_hash TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
 expires_at DOUBLE PRECISION NOT NULL, user_id UUID REFERENCES pq_users(id), consumed_at DOUBLE PRECISION
);
CREATE TABLE IF NOT EXISTS pq_reports (
 id UUID PRIMARY KEY, user_id UUID NOT NULL REFERENCES pq_users(id), created_at TEXT NOT NULL,
 source TEXT NOT NULL, envelope_json TEXT NOT NULL, requester_connection_id UUID,
 FOREIGN KEY(requester_connection_id,user_id) REFERENCES pq_agent_tokens(id,user_id)
);
CREATE INDEX IF NOT EXISTS pq_reports_by_owner ON pq_reports(user_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS pq_paid_scans (
 payment_id TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES pq_users(id),
 resource TEXT NOT NULL, source TEXT NOT NULL, report_json TEXT NOT NULL, start_block TEXT NOT NULL,
 lease UUID, lease_until DOUBLE PRECISION, receipt_json TEXT, envelope_json TEXT
);
CREATE TABLE IF NOT EXISTS pq_rate_limits (key TEXT PRIMARY KEY,hits INTEGER NOT NULL,expires_at DOUBLE PRECISION NOT NULL);
CREATE TABLE IF NOT EXISTS pq_wallets (
 address TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES pq_users(id), created_at DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS pq_wallets_by_owner ON pq_wallets(user_id);
CREATE TABLE IF NOT EXISTS pq_wallet_challenges (
 message_hash TEXT PRIMARY KEY, address TEXT NOT NULL, purpose TEXT NOT NULL,
 user_id UUID REFERENCES pq_users(id), expires_at DOUBLE PRECISION NOT NULL
);
`;

export async function initializePostgres(database) {
  await database.transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(1364218192)');
    for (const statement of POSTGRES_SCHEMA.split(';').map(value => value.trim()).filter(Boolean)) await client.query(statement);
  });
}
