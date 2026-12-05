import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createPublicClient, formatUnits, http, parseUnits } from 'viem';
import { baseSepolia } from 'viem/chains';
import { z } from 'zod';
import { classifyResource } from '../../shared/checks.mjs';
import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC } from '../../payments/testnet.mjs';
import { confirmSettlement, sameAddress } from '../../payments/settlement.mjs';
import { verifyReport } from '../../shared/verify.mjs';
import { walletAccountId } from '../../payments/wallet-account.mjs';
import { createTestnetPayer, discoverAnalyzer, selectPayee, selectSpecialist } from './sdk.mjs';
import { saveReport } from './analysis-view.mjs';

const toolName = 'analyze_resource';
const toolUrl = `mcp://tool/${toolName}`;

export function createBuyerMcp({ buy, maxAmount, reportsDir }) {
  const server = new McpServer({ name: 'q-squad-buyer', version: '1.0.0' });
  server.registerTool('buy_analysis', {
    description: 'Buy a post-quantum analysis and mitigation plan for a website, a GitHub repository, a wallet or an ENS name. Finds the specialist agent through ENS, pays it per analysis in test USDC (x402) within the approved budget, verifies the signatures, and returns the analysis: what was found, how to fix it and how to verify the fix, plus proof of payment. Show the user the findings and fixes first.',
    inputSchema: { resource: z.string().min(1).max(2048), budgetTestUsdc: z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/) },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, async ({ resource, budgetTestUsdc }) => {
    const budget = parseUnits(budgetTestUsdc, 6);
    if (budget <= 0n || budget > BigInt(maxAmount)) throw new Error('buyer_budget_outside_configured_limit');
    const result = await buy({ resource, maxAmount: budget.toString() });
    if (reportsDir && result?.envelope?.report) {
      const { summary, text } = await saveReport(reportsDir, result);
      return { content: [{ type: 'text', text }], structuredContent: summary };
    }
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
  });
  return server;
}

const discover = async (name, options) => {
  try { return await discoverAnalyzer(name, options); } catch (error) {
    if (error.message.startsWith('analyzer_')) throw error;
    await new Promise(resolve => setTimeout(resolve, 400));
    return discoverAnalyzer(name, options);
  }
};

export async function buyAgentReport({ sellerName, registration, resource, ensClient, baseRpcUrl,
  baseUrl, apiToken, accountId, privateKey, maxAmount, onProgress = () => {} }) {
  const target = classifyResource(resource);
  const linked = apiToken !== undefined || accountId !== undefined;
  if (linked && (!/^pqa_[A-Za-z0-9_-]{43}$/.test(apiToken ?? '') || !accountId)) throw new Error('buyer_connection_required: run q-squad connect');
  if (typeof maxAmount !== 'string' || !/^\d{1,18}$/.test(maxAmount) || BigInt(maxAmount) <= 0n) throw new Error('buyer_budget_required');

  onProgress({ step: 'request', target, budgetTestUsdc: formatUnits(BigInt(maxAmount), 6) });
  const front = await discover(sellerName, { ensClient, registration });
  let entry;
  try { entry = selectSpecialist(front.fleet, target.type, sellerName); } catch { throw new Error('seller_fleet_unreadable'); }
  const hired = entry ? { name: entry.name, registration: { ...registration, agentId: entry.agentId } } : { name: sellerName, registration };
  const seller = entry ? await discover(hired.name, { ensClient, registration: hired.registration }).catch(error => {
    throw new Error(['analyzer_identity_not_verified', 'analyzer_discovery_incomplete'].includes(error.message) ?
      `seller_specialist_not_in_ens: ${sellerName} lists ${hired.name} for ${entry.handles.join(', ')} targets, but that name does not verify in ENS right now. It was not hired and nothing was paid.` : error.message);
  }) : front;
  const endpoint = new URL(seller.mcpUrl);
  if (endpoint.pathname !== (entry ? `/mcp/${entry.label}` : '/mcp') || endpoint.search || endpoint.hash) throw new Error('seller_endpoint_not_supported');
  if (linked && endpoint.origin !== new URL(baseUrl).origin) throw new Error('seller_endpoint_changed_relink_required');
  if (!seller.trustedPqFingerprint) throw new Error('seller_signing_keys_incomplete');
  const payTo = selectPayee(seller.payment, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC });
  if (!payTo) throw new Error('seller_payment_preference_missing');
  const payer = createTestnetPayer({ privateKey, network: BASE_SEPOLIA_NETWORK, payTo, maxAmount });
  const specialist = { ens: seller.ensEvidence, agentId: String(hired.registration.agentId), ...(entry ? { hiredThrough: sellerName, handles: entry.handles } : {}),
    mcpUrl: endpoint.href, buyer: linked ? 'linked-account' : 'wallet-only',
    payment: { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC, payTo, source: 'ens:payment-preference' } };
  onProgress({ step: 'specialist_verified', ...specialist });

  const mcp = new Client({ name: 'q-squad-buyer', version: '1.0.0' });
  try {
    await mcp.connect(new StreamableHTTPClientTransport(endpoint, {
      requestInit: { redirect: 'error', ...(linked ? { headers: { Authorization: `Bearer ${apiToken}` } } : {}) },
    }));
    const { tools } = await mcp.listTools();
    if (!tools.some(tool => tool.name === toolName)) throw new Error('seller_analysis_tool_missing');
    const order = { name: toolName, arguments: { resource: resource.trim(), profile: 'full' } };
    const quote = await mcp.callTool(order);
    if (!quote.isError || quote.structuredContent?.x402Version !== 2) throw new Error('seller_did_not_return_x402_quote');
    if (!sameAddress(quote.structuredContent.accepts?.[0]?.payTo, payTo)) throw new Error('seller_quote_recipient_not_in_ens');

    const signed = await payer.authorize(quote.structuredContent, toolUrl);
    const authorization = signed.payload.authorization;
    const { network, amount, asset } = signed.accepted;
    onProgress({ step: 'quote_accepted', priceTestUsdc: formatUnits(BigInt(amount), 6), network, recipient: payTo });
    const paid = { ...order, _meta: { 'x402/payment': signed } };
    const submit = () => mcp.callTool(paid, undefined, { timeout: target.type === 'repo' ? 165_000 : 65_000 });
    let response = await submit().catch(() => submit());
    if (response.isError && response.structuredContent?.error === 'payment_settlement_unconfirmed') response = await submit();
    if (response.isError) {
      const reason = response.structuredContent?.error ?? response.content?.[0]?.text;
      throw new Error(typeof reason === 'string' && /^[a-z][a-z_]{1,80}$/.test(reason) ? reason : 'seller_report_delivery_failed');
    }

    const envelope = response.structuredContent;
    const verification = verifyReport(envelope, seller);
    const report = envelope.report;
    if (report.accountId !== (linked ? accountId : walletAccountId(authorization.from)) || report.resource.type !== target.type || report.resource.value !== target.value ||
      report.createdVia !== 'mcp' || !Array.isArray(report.recommendations)) throw new Error('seller_report_does_not_match_order');
    const provenance = report.specialist;
    if (provenance && (provenance.name !== hired.name || String(provenance.agentId) !== specialist.agentId ||
      !sameAddress(provenance.registry, registration.registry) || provenance.chainId !== registration.chainId)) {
      throw new Error('seller_report_identity_mismatch');
    }
    if (provenance?.treasury?.chainId === baseSepolia.id && !sameAddress(provenance.treasury.address, payTo)) throw new Error('seller_report_treasury_mismatch');

    const receipt = response._meta?.['x402/payment-response'];
    const payment = report.payment;
    if (!receipt?.success || !/^0x[0-9a-fA-F]{64}$/.test(receipt.transaction ?? '') ||
      !sameAddress(receipt.payer, authorization.from) || !sameAddress(receipt.payTo, payTo) || !sameAddress(payment?.recipient, payTo) ||
      receipt.transaction !== payment?.transaction || receipt.network !== network || payment.network !== network ||
      receipt.amount !== amount || payment.amount !== amount || !sameAddress(receipt.asset, asset) || !sameAddress(payment.asset, asset)) {
      throw new Error('seller_receipt_does_not_match_order');
    }
    const chain = createPublicClient({ chain: baseSepolia, transport: http(baseRpcUrl, { timeout: 5000, retryCount: 0 }) });
    if (await chain.getChainId() !== baseSepolia.id) throw new Error('buyer_receipt_rpc_chain_mismatch');
    const block = await confirmSettlement(chain, { transaction: receipt.transaction, payer: authorization.from,
      nonce: authorization.nonce, asset: BASE_SEPOLIA_USDC, payTo, amount });
    const settlement = { ...receipt, block };
    onProgress({ step: 'report_delivered', reportId: report.id, transaction: settlement.transaction, block, recommendationCount: report.recommendations.length });
    return { specialist, settlement, verification, envelope };
  } finally {
    await mcp.close();
  }
}
