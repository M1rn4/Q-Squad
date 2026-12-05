import { HttpError } from './accounts.mjs';

export function createReportStore({ database }) {
  const valid = id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id);
  return {
    async get(userId, id) {
      if (!valid(userId) || !valid(id)) return null;
      const row = database.prepare('SELECT envelope_json FROM reports WHERE id = ? AND user_id = ?').get(id, userId);
      return row ? JSON.parse(row.envelope_json) : null;
    },
    async put(userId, envelope, source) {
      if (!valid(userId) || !valid(envelope?.report?.id) || envelope.report.accountId !== userId) throw new Error('invalid_report_owner');
      database.prepare('INSERT INTO reports (id,user_id,created_at,source,envelope_json,requester_connection_id) VALUES (?,?,?,?,?,?)')
        .run(envelope.report.id, userId, envelope.report.createdAt, source, JSON.stringify(envelope), envelope.report.requesterConnectionId ?? null);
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
      const rows = database.prepare(`SELECT id,created_at,source,envelope_json FROM reports
        WHERE user_id = ? AND (created_at < ? OR (created_at = ? AND id < ?))
        ORDER BY created_at DESC,id DESC LIMIT ?`).all(userId, boundary.createdAt, boundary.createdAt, boundary.id, limit + 1);
      const items = rows.slice(0, limit).map(row => {
        const report = JSON.parse(row.envelope_json).report;
        return { id: row.id, createdAt: row.created_at, source: row.source, requesterConnectionId: report.requesterConnectionId ?? null, resource: report.resource, levels: report.levels };
      });
      const last = items.at(-1);
      return { items, nextCursor: rows.length > limit ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString('base64url') : null };
    },
  };
}
