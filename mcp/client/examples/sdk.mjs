import { loadClient } from 'q-squad/local';

const client = await loadClient(process.env.Q_SQUAD_CONFIG ?? 'client.json');
const report = await client.analyze(process.argv[2] ?? 'q-squad.eth', {
  profile: process.argv.includes('--full') ? 'full' : 'basic',
});
const stored = await client.getReport(report.report.id);
console.log(JSON.stringify({ reportId: stored.report.id, accountId: stored.report.accountId,
  connectionId: stored.report.requesterConnectionId, verification: client.verifyReport(stored),
  history: await client.listReports({ limit: 5 }) }, null, 2));
