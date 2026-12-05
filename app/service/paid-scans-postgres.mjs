import { randomUUID } from 'node:crypto';
import { HttpError } from './auth-secrets.mjs';

export function createHostedPaidScans({ database, payments }) {
  const lookup = async key => (await database.query('SELECT * FROM pq_paid_scans WHERE payment_id=$1', [key])).rows[0];

  return async function checkout({ principal, resource, resourceUrl, source, payment, prepareReport, sign }) {
    const authorization = payments.inspect(payment, resourceUrl);
    if (!authorization) throw new HttpError(402, 'invalid_testnet_payment');
    const paymentId = [payments.offer.network, payments.offer.asset.toLowerCase(), authorization.payer.toLowerCase(), authorization.nonce].join(':');
    const owner = principal.user.id;
    async function verify() {
      try {
        if (!(await payments.verify(payment)).isValid) throw new HttpError(402, 'payment_not_verified');
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(502, 'payment_verification_unavailable');
      }
    }
    let row = await lookup(paymentId);
    let verified = false;
    if (!row) {
      let block;
      try {
        block = await payments.block();
      } catch {
        throw new HttpError(502, 'payment_verification_unavailable');
      }
      await verify();
      verified = true;
      await database.query(`INSERT INTO pq_paid_scans (payment_id,user_id,resource,source,report_json,start_block)
        VALUES ($1,$2,$3,$4,'',$5) ON CONFLICT DO NOTHING`, [paymentId, owner, resource, source, block]);
      row = await lookup(paymentId);
    }
    if (row.user_id !== owner || row.resource !== resource) throw new HttpError(409, 'payment_resource_conflict');
    if (row.receipt_json) return { envelope: JSON.parse(row.envelope_json), receipt: JSON.parse(row.receipt_json) };
    const lease = randomUUID();
    const now = Date.now();
    const claim = await database.query(`UPDATE pq_paid_scans SET lease=$2,lease_until=$3
      WHERE payment_id=$1 AND receipt_json IS NULL AND (lease_until IS NULL OR lease_until<$4) RETURNING *`, [paymentId, lease, now + 190_000, now]);
    if (!claim.rows.length) throw new HttpError(409, 'payment_in_progress');
    try {
      row = claim.rows[0];
      let report;
      if (row.report_json) report = JSON.parse(row.report_json);
      else {
        if (!verified) await verify();
        report = await prepareReport();
        const stored = await database.query('UPDATE pq_paid_scans SET report_json=$3,source=$4 WHERE payment_id=$1 AND lease=$2 RETURNING payment_id',
          [paymentId, lease, JSON.stringify(report), source]);
        if (!stored.rows.length) throw new HttpError(409, 'payment_in_progress');
      }
      let receipt;
      try {
        receipt = await payments.recover(authorization, row.start_block) ?? await payments.settle(payment, authorization);
      } catch {
        throw new HttpError(502, 'payment_settlement_unconfirmed');
      }
      report.payment = { network: receipt.network, asset: receipt.asset, amount: receipt.amount,
        recipient: receipt.payTo, transaction: receipt.transaction };
      const envelope = sign(report);
      await database.transaction(async client => {
        const changed = await client.query(`UPDATE pq_paid_scans SET receipt_json=$3,envelope_json=$4,lease=NULL,lease_until=NULL
          WHERE payment_id=$1 AND lease=$2 RETURNING payment_id`, [paymentId, lease, JSON.stringify(receipt), JSON.stringify(envelope)]);
        if (!changed.rows.length) throw new HttpError(409, 'payment_in_progress');
        await client.query('INSERT INTO pq_reports (id,user_id,created_at,source,envelope_json,requester_connection_id) VALUES ($1,$2,$3,$4,$5,$6)',
          [report.id, owner, report.createdAt, report.createdVia, JSON.stringify(envelope), report.requesterConnectionId]);
      });
      return { envelope, receipt };
    } finally {
      await database.query('UPDATE pq_paid_scans SET lease=NULL,lease_until=NULL WHERE payment_id=$1 AND lease=$2', [paymentId, lease]);
    }
  };
}
