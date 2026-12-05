import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LuxorSandbox, stdoutText } from '@luxorai/sandbox';
import { GITHUB_DEMO_TARGET } from '../../shared/checks.mjs';
import { HttpError } from '../service/auth-secrets.mjs';

const MAX_READY_MS = 60_000;
const SOURCE = '/home/tenki/q-squad-signing.py';
const ARTIFACT = '/home/tenki/q-squad-signing.pyc';
const SAMPLE_SOURCE =
  'from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey\n' +
  '\n' +
  '\n' +
  'def create_signing_key():\n' +
  '    return Ed25519PrivateKey.generate()\n';
const APPROVED_SOURCE_SHA256 = '331ff9b759bf4144162a32b39c46989d656d29a98a53adc972f9df945722fc68';
const GITHUB_REVISION = {
  url: GITHUB_DEMO_TARGET,
  commit: '4dcad6240cf6410cf699a5f1763f92bc3dc8cce5',
  path: 'tests/hazmat/primitives/test_ed25519.py',
  sourceSha256: 'd85a6f9838b89b0c69c67c5c505e14aca61670d973463448002b53916c444f3c',
};
const successful = result => result.status === 'SUCCEEDED' && result.exitCode === 0;
const run = (session, ...argv) => session.exec(argv, { timeoutMs: 5000, withSecrets: false, maxOutputBytes: 2048 });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function demoCommit() {
  const directory = await mkdtemp(join(tmpdir(), 'q-squad-source-'));
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: directory, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Q-Squad', GIT_AUTHOR_EMAIL: 'demo@example.invalid',
      GIT_COMMITTER_NAME: 'Q-Squad', GIT_COMMITTER_EMAIL: 'demo@example.invalid',
      GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await writeFile(join(directory, 'signing.py'), SAMPLE_SOURCE);
    git('init', '--quiet', '--object-format=sha1', '--template=');
    git('add', 'signing.py');
    git('commit', '--quiet', '-m', 'Approved repository fixture');
    const commit = git('rev-parse', 'HEAD').toString().trim();
    const source = git('show', `${commit}:signing.py`);
    const sourceSha256 = hash(source);
    if (sourceSha256 !== APPROVED_SOURCE_SHA256) throw new HttpError(422, 'unapproved_repository_revision');
    return { commit, source, sourceSha256, path: 'signing.py' };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function githubRevision() {
  const { commit, path, sourceSha256 } = GITHUB_REVISION;
  const response = await fetch(`https://raw.githubusercontent.com/pyca/cryptography/${commit}/${path}`, {
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('github_revision_unavailable');
  const source = new Uint8Array(await response.arrayBuffer());
  if (hash(source) !== sourceSha256) throw new Error('github_revision_digest_mismatch');
  return { ...GITHUB_REVISION, source };
}

const probe = `
import socket
try:
    with socket.create_connection(("1.1.1.1", 443), timeout=2):
        print("connected")
except OSError:
    print("blocked")
`;

const inventory = `
import ast
import sys
with open(sys.argv[1], encoding="utf-8") as source:
    tree = ast.parse(source.read())
for node in ast.walk(tree):
    if isinstance(node, ast.ImportFrom) and node.module == "cryptography.hazmat.primitives.asymmetric.ed25519":
        if any(item.name == "Ed25519PrivateKey" for item in node.names):
            print(node.lineno)
`;

async function terminate(session) {
  if (session.state === 'TERMINATED') return true;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await session.close();
      if (session.state !== 'TERMINATED') await session.refresh();
      if (session.state === 'TERMINATED') return true;
    } catch {
    }
    await new Promise(resolve => setTimeout(resolve, 750));
  }
  return false;
}

function createRepositoryEvaluator({ apiKey, loadRevision, onObservation = () => {} }) {
  if (!apiKey) throw new Error('luxor_api_key_required');
  return async () => {
    const client = new LuxorSandbox({ authToken: apiKey, baseUrl: 'https://api.luxor.ai', timeoutMs: 8000, dataPlaneReadyTimeoutMs: 8000 });
    let session;
    let phase = 'source';
    const evidence = { provider: 'Luxor', hardwareAttestation: 'unavailable' };
    try {
      const revision = await loadRevision();
      const { source, ...provenance } = revision;
      Object.assign(evidence, provenance);
      phase = 'provision';
      session = await client.create({
        name: 'q-squad-approved-repository', cpuCores: 2, memoryMb: 4096, diskSizeGb: 5,
        allowInbound: false, allowOutbound: false, disableTailnet: true, disableStorageDefaults: true,
        maxDurationMs: 120_000, waitReady: false,
      });
      evidence.sessionId = session.id;
      onObservation({ phase: 'created', sessionId: session.id });
      phase = 'startup';
      await session.waitReady(MAX_READY_MS);
      await session.refresh();
      phase = 'isolation';
      evidence.inboundEnabled = session.inboundEnabled;
      evidence.outboundEnabled = session.outboundEnabled;
      if (session.inboundEnabled !== false || session.outboundEnabled !== false ||
          session.hasRuntimeSecrets || session.volumeMounts.length || session.tailnetStatus?.ips.length) {
        throw new Error('sandbox_isolation_unconfirmed');
      }
      const network = await run(session, 'python3', '-I', '-c', probe);
      const observed = stdoutText(network).trim();
      if (!successful(network) || observed !== 'blocked') throw new Error('sandbox_egress_probe_failed');
      evidence.egressProbe = { destination: '1.1.1.1:443', result: 'blocked' };

      phase = 'staging';
      await session.writeFile(SOURCE, source);
      if (hash(await session.readFile(SOURCE)) !== revision.sourceSha256) throw new Error('sandbox_source_digest_mismatch');
      phase = 'compilation';
      const version = await run(session, 'python3', '--version');
      const runtime = stdoutText(version).trim();
      if (!successful(version) || !/^Python 3\.\d+\.\d+$/.test(runtime)) throw new Error('sandbox_toolchain_unavailable');
      evidence.runtime = runtime;
      const compiled = await run(session, 'python3', '-I', '-c',
        'import py_compile, sys; py_compile.compile(sys.argv[1], cfile=sys.argv[2], dfile=sys.argv[3], doraise=True, invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH)',
        SOURCE, ARTIFACT, revision.path);
      evidence.compileStatus = compiled.status;
      evidence.exitCode = compiled.exitCode;
      if (successful(compiled)) {
        evidence.artifactSha256 = hash(await session.readFile(ARTIFACT));
        phase = 'inventory';
        const result = await run(session, 'python3', '-I', '-c', inventory, SOURCE);
        if (!successful(result)) throw new Error('sandbox_inventory_failed');
        const lines = stdoutText(result).trim();
        evidence.ed25519ImportLines = lines ? lines.split('\n').map(Number) : [];
        if (evidence.ed25519ImportLines.some(line => !Number.isSafeInteger(line) || line < 1)) throw new Error('sandbox_inventory_invalid');
      }
    } catch (error) {
      onObservation({ phase, errorType: error.constructor.name });
      throw new HttpError(503, 'repository_sandbox_unavailable');
    } finally {
      try {
        if (session) {
          const terminated = await terminate(session);
          onObservation({ phase: 'cleanup', sessionId: session.id, terminated });
          if (!terminated) throw new HttpError(503, 'repository_cleanup_unconfirmed');
          evidence.terminalState = 'TERMINATED';
        }
      } finally { client.close(); }
    }
    return evidence;
  };
}

export function createRepositoryDemo(options) {
  const evaluate = createRepositoryEvaluator({ ...options, loadRevision: demoCommit });
  let current;
  return () => current ??= evaluate().catch(error => {
    current = undefined;
    throw error;
  });
}

export function createGithubRepositoryEvaluator(options) {
  return createRepositoryEvaluator({ ...options, loadRevision: githubRevision });
}
