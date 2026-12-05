import { HttpError } from './auth-secrets.mjs';
const valid = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
export function createPostgresReportStore({ database }) {
  return {
    async get(userId, id) {
      if (!valid(userId) || !valid(id)) return null;
      const { rows } = await database.query('SELECT envelope_json FROM pq_reports WHERE id=$1 AND user_id=$2', [id, userId]);
      return rows[0] ? JSON.parse(rows[0].envelope_json) : null;
    },
    async put(userId, envelope, source) {
      const report = envelope?.report;
      if (!valid(userId) || !valid(report?.id) || report.accountId !== userId) throw new Error('invalid_report_owner');
      await database.query('INSERT INTO pq_reports (id,user_id,created_at,source,envelope_json,requester_connection_id) VALUES ($1,$2,$3,$4,$5,$6)', [report.id, userId, report.createdAt, source, JSON.stringify(envelope), report.requesterConnectionId ?? null]);
    },
    async list(userId, { limit = 25, cursor } = {}) {
      if (!valid(userId) || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, 'invalid_report_page');
      let boundary = { createdAt: '9999', id: 'ffffffff-ffff-ffff-ffff-ffffffffffff' };
      if (cursor) {
        try {
          if (cursor.length > 256) throw new Error();
          boundary = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
          if (!valid(boundary.id) || typeof boundary.createdAt !== 'string' || !Number.isFinite(Date.parse(boundary.createdAt))) throw new Error();
        } catch { throw new HttpError(400, 'invalid_report_cursor'); }
      }
      const { rows } = await database.query(`SELECT id,created_at,source,envelope_json FROM pq_reports WHERE user_id=$1 AND (created_at<$2 OR (created_at=$2 AND id<$3)) ORDER BY created_at DESC,id DESC LIMIT $4`, [userId, boundary.createdAt, boundary.id, limit + 1]);
      const items = rows.slice(0, limit).map(row => {
        const report = JSON.parse(row.envelope_json).report;
        return { id: row.id, createdAt: row.created_at, source: row.source, requesterConnectionId: report.requesterConnectionId ?? null,
          resource: report.resource, levels: report.levels, ...(report.payment ? { payment: report.payment } : {}),
          ...(report.backup ? { backupWrapping: report.backup.wrapping } : {}) };
      });
      const last = items.at(-1);
      return { items, nextCursor: rows.length > limit ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString('base64url') : null };
    },
  };
}
