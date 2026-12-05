import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { classifyResource } from '../../shared/checks.mjs';
import { TEST_PRICE } from '../../payments/testnet.mjs';
import { readConfigIfPresent } from './local-config.mjs';

export async function launchAgent({ resource, file, cliPath }) {
  classifyResource(resource);
  const config = resolve(file);
  const profile = await readConfigIfPresent(config);
  if (!profile?.walletPath) throw new Error('Run q-squad setup to prepare the buyer first.');
  if (BigInt(profile.maxAmount) < BigInt(TEST_PRICE)) throw new Error('The buyer profile requires a 0.001 test USDC order limit.');

  const workspace = await mkdtemp(join(tmpdir(), 'q-squad-agent-'));
  try {
    const prompt = `Use buy_analysis once for ${JSON.stringify(resource)}. ` +
      'I authorize at most 0.001 test USDC on Base Sepolia. Report the specialist, who was paid and where that address came from, the amount, ' +
      'the settlement transaction, signature verification, report ID and recommended action. Answer in short plain-text lines, one fact per line, no tables.';
    const env = { ...process.env };
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
    const args = ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--sandbox', 'read-only',
      '--disable', 'shell_tool', '--disable', 'unified_exec', '--cd', workspace,
      '-c', 'mcp_servers.qsquad.command=' + JSON.stringify(process.execPath),
      '-c', 'mcp_servers.qsquad.args=' + JSON.stringify([cliPath, 'buyer-order', config, resource]),
      '-c', 'mcp_servers.qsquad.enabled_tools=["buy_analysis"]',
      '-c', 'mcp_servers.qsquad.tools.buy_analysis.approval_mode="approve"',
      '-c', 'mcp_servers.qsquad.tool_timeout_sec=185', prompt];
    const child = spawn('codex', args, { env, stdio: ['ignore', process.stdout.isTTY ? 'ignore' : 'inherit', 'inherit'] });
    const exit = await new Promise((complete, reject) => {
      child.once('error', error => reject(error.code === 'ENOENT' ? new Error('Install and sign in to Codex CLI first.') : error));
      child.once('close', complete);
    });
    if (exit !== 0) throw new Error('Codex exited before completing the request.');
  } finally { await rm(workspace, { recursive: true, force: true }); }
}
