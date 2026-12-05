import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

export function createMcpServer({ scan, getReport, listReports, verify, repositoryTarget, backupTargets = [] }) {
  const mcp = new McpServer({ name: 'q-squad', version: '0.1.0' });
  const output = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value });
  const repositoryDescription = repositoryTarget ? ` Request ${repositoryTarget} with profile full for an isolated build and signing inventory.` : '';
  const backupDescription = backupTargets.length ? ` Inspect the file-key protection of a registered age backup (${backupTargets.join(' or ')}) with profile full.` : '';
  mcp.registerTool('analyze_resource', { description: `Analyze an ENS agent, HTTPS endpoint or EVM wallet. The signed analysis includes a prioritized mitigation plan in report.recommendations.${repositoryDescription}${backupDescription}`,
    inputSchema: { resource: z.string().min(1).max(2048), profile: z.enum(['basic', 'full']).default('basic') }, annotations: { readOnlyHint: false, destructiveHint: false } },
  async ({ resource, profile }, { _meta } = {}) => {
    let receipt;
    try {
      const result = output(await scan({ resource, profile, payment: _meta?.['x402/payment'] }, value => { receipt = value; }));
      if (receipt) result._meta = { 'x402/payment-response': receipt };
      return result;
    } catch (error) {
      if (error.paymentRequired) return { ...output(error.paymentRequired), isError: true };
      throw error;
    }
  });
  if (!listReports) return mcp;
  mcp.registerTool('list_analyses', { description: 'List the analyses that belong to the connected account.',
    inputSchema: { limit: z.number().int().min(1).max(100).default(25), cursor: z.string().max(256).optional() }, annotations: { readOnlyHint: true } },
  async input => output(await listReports(input)));
  mcp.registerTool('get_analysis', { inputSchema: { reportId: z.string().uuid() }, annotations: { readOnlyHint: true } }, async ({ reportId }) => {
    const report = await getReport(reportId);
    if (!report) throw new Error('report_not_found');
    return output(report);
  });
  mcp.registerTool('verify_analysis', { inputSchema: { reportId: z.string().uuid() }, annotations: { readOnlyHint: true } }, async ({ reportId }) => {
    const report = await getReport(reportId);
    if (!report) throw new Error('report_not_found');
    return output(verify(report));
  });
  return mcp;
}

export async function handleMcp(req, res, services) {
  const server = createMcpServer(services);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.once('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
