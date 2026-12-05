import { readFile } from 'node:fs/promises';
import { createTestnetPayer } from '../sdk.mjs';
import { readWallet } from '../wallet.mjs';
import { verifyReport } from '../../../shared/verify.mjs';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'q-squad-example', version: '1.0.0' });
const config = resolve(process.env.Q_SQUAD_CONFIG ?? 'client.json');
const http = process.argv.includes('--http');
const settings = http ? JSON.parse(await readFile(config, 'utf8')) : null;
const transport = http ? new StreamableHTTPClientTransport(new URL('/mcp', settings.baseUrl), {
  requestInit: { headers: { Authorization: `Bearer ${settings.apiToken ?? process.env.Q_SQUAD_API_TOKEN}` } },
}) : new StdioClientTransport({ command: process.execPath,
  args: [fileURLToPath(new URL('../cli.mjs', import.meta.url)), 'mcp', config],
  stderr: 'inherit',
  env: { ...process.env },
});
try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  const params = { name: 'analyze_resource', arguments: {
    resource: process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'q-squad.eth',
    profile: process.argv.includes('--full') ? 'full' : 'basic',
  } };
  let analysis = await client.callTool(params);
  if (http && params.arguments.profile === 'full' && analysis.isError && analysis.structuredContent?.x402Version === 2) {
    if (!settings.walletPath) throw new Error('payment_wallet_required');
    const { privateKey } = await readWallet(settings.walletPath);
    const payer = createTestnetPayer({ ...settings, privateKey });
    const payment = await payer.authorize(analysis.structuredContent, 'mcp://tool/analyze_resource');
    const authorized = { ...params, _meta: { 'x402/payment': payment } };
    analysis = await client.callTool(authorized, undefined, { timeout: 65_000 });
    if (analysis.structuredContent?.error === 'payment_settlement_unconfirmed') {
      analysis = await client.callTool(authorized, undefined, { timeout: 65_000 });
    }
  }
  if (analysis.isError) throw new Error(analysis.content?.[0]?.text ?? 'analysis_failed');
  if (http) {
    verifyReport(analysis.structuredContent, settings);
    if (settings.accountId && analysis.structuredContent.report.accountId !== settings.accountId) throw new Error('report_account_mismatch');
  }
  const reportId = analysis.structuredContent.report.id;
  const verification = await client.callTool({ name: 'verify_analysis', arguments: { reportId } });
  const history = await client.callTool({ name: 'list_analyses', arguments: { limit: 5 } });
  console.log(JSON.stringify({ tools, reportId, accountId: analysis.structuredContent.report.accountId,
    recommendations: analysis.structuredContent.report.recommendations, payment: analysis.structuredContent.report.payment,
    repository: analysis.structuredContent.report.repository,
    verification: verification.structuredContent, history: history.structuredContent }, null, 2));
} finally { await client.close(); }
