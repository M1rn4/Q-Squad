import { homedir } from 'node:os';
import { relative } from 'node:path';

export function displayPath(path) {
  const local = relative(process.cwd(), path);
  if (!local.startsWith('..')) return `./${local}`;
  const home = relative(homedir(), path);
  return home.startsWith('..') ? path : `~/${home}`;
}
