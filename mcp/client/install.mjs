import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import manifest from './package.json' with { type: 'json' };
import { displayPath } from './paths.mjs';

const NAME = 'q-squad';
export const TARGETS = { 'claude-desktop': 'Claude Desktop', 'claude-code': 'Claude Code', codex: 'Codex' };
export const INSTALL_USAGE = `install <${Object.keys(TARGETS).join('|')}> [buyer.json]`;

const spawn = (command, args, env) => spawnSync(command, args, { encoding: 'utf8', env, timeout: 60_000 });

function buyerServer(profile) {
  const bin = dirname(process.execPath);
  const npx = join(bin, process.platform === 'win32' ? 'npx.cmd' : 'npx');
  const standard = resolve(homedir(), '.q-squad', 'buyer.json');
  const system = process.platform === 'win32' ? (process.env.PATH ?? '').split(delimiter).filter(Boolean) : ['/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const path = [...new Set([bin, ...system])].join(delimiter);
  const source = process.env.Q_SQUAD_INSTALL_PACKAGE;
  return { command: existsSync(npx) ? npx : 'npx', env: { PATH: path },
    args: ['-y', ...(source ? [`--package=${source}`, NAME] : [`${NAME}@${manifest.version}`]), 'buyer-mcp', ...(resolve(profile) === standard ? [] : [resolve(profile)])] };
}

function desktopConfig(home, platform) {
  const roaming = home === homedir() && process.env.APPDATA ? process.env.APPDATA : join(home, 'AppData', 'Roaming');
  const folder = platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Claude')
    : platform === 'win32' ? join(roaming, 'Claude') : join(home, '.config', 'Claude');
  return join(folder, 'claude_desktop_config.json');
}

async function installDesktop({ home, platform, server, notify }) {
  const file = desktopConfig(home, platform);
  if (!existsSync(dirname(file))) throw new Error('Claude Desktop was not found on this computer. Install it from https://claude.ai/download, open it once and run this again.');
  let config = {};
  if (existsSync(file)) {
    try { config = JSON.parse(await readFile(file, 'utf8')); } catch { config = null; }
    const servers = config?.mcpServers ?? {};
    if (!config || typeof config !== 'object' || Array.isArray(config) || typeof servers !== 'object' || Array.isArray(servers)) {
      throw new Error(`Nothing was changed: ${displayPath(file)} is not a valid settings file. Fix it and run this again.`);
    }
  }
  if (isDeepStrictEqual(config.mcpServers?.[NAME], server)) return notify('Claude Desktop already has the q-squad tool. Nothing was changed.');
  if (existsSync(file)) {
    const backup = `${file}.backup-${new Date().toISOString().replace(/[-:]|\..+/g, '').replace('T', '-')}`;
    await copyFile(file, backup);
    notify(`Previous settings saved as ${displayPath(backup)}`);
  }
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ ...config, mcpServers: { ...config.mcpServers, [NAME]: server } }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  await rename(temporary, file);
  notify('Added the q-squad tool to Claude Desktop. Quit Claude completely and open it again to load it.');
}

function installWithCli({ title, command, remove, add, run, env, notify }) {
  const missing = new Error(`${title} was not found on this computer (the "${command}" command is missing). Nothing was changed.`);
  if (run(command, remove, env).error?.code === 'ENOENT') throw missing;
  const result = run(command, add, env);
  if (result.error?.code === 'ENOENT') throw missing;
  if (result.status !== 0) throw new Error(`${title} did not accept the tool: ${`${result.stderr ?? ''}${result.stdout ?? ''}`.trim().split('\n').pop() || 'unknown error'}`);
  notify(`Added the q-squad tool to ${title}. Open a new ${title} session to use it.`);
}

export async function install(target, { profile = process.env.Q_SQUAD_CONFIG ?? resolve(homedir(), '.q-squad', 'buyer.json'), home = process.env.Q_SQUAD_INSTALL_HOME ?? homedir(), platform = process.platform, run = spawn, notify = console.log } = {}) {
  if (!Object.hasOwn(TARGETS, target ?? '')) throw new Error(`Usage: ${INSTALL_USAGE}`);
  const server = buyerServer(profile);
  const env = home === homedir() ? process.env : { ...process.env, HOME: home, USERPROFILE: home };
  const launch = ['--', server.command, ...server.args];
  if (target === 'claude-desktop') await installDesktop({ home, platform, server, notify });
  if (target === 'claude-code') installWithCli({ title: TARGETS[target], command: 'claude', run, env, notify,
    remove: ['mcp', 'remove', '--scope', 'user', NAME], add: ['mcp', 'add', '--scope', 'user', NAME, '-e', `PATH=${server.env.PATH}`, ...launch] });
  if (target === 'codex') installWithCli({ title: TARGETS[target], command: 'codex', run, env, notify,
    remove: ['mcp', 'remove', NAME], add: ['mcp', 'add', NAME, '--env', `PATH=${server.env.PATH}`, ...launch] });
  if (!existsSync(resolve(profile))) notify('This buyer has no wallet yet: run "q-squad setup --prepare-only" before using the tool.');
  return TARGETS[target];
}
