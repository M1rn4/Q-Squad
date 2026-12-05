import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const output = resolve(process.argv[2] ?? 'dist');
await mkdir(output, { recursive: true });
const stage = await mkdtemp(join(output, '.pack-'));
try {
  const { private: _, ...manifest } = JSON.parse(await readFile('mcp/client/package.json', 'utf8'));
  const { dependencies } = JSON.parse(await readFile('package.json', 'utf8'));
  const entryPoints = ['cli', 'sdk', 'buyer', 'local-config'].map(name => `mcp/client/${name}.mjs`);
  const { metafile } = await build({ entryPoints, outdir: join(stage, 'dist'), bundle: true, packages: 'external',
    platform: 'node', target: 'node24', format: 'esm', outExtension: { '.js': '.mjs' }, metafile: true });
  const external = [...new Set(Object.values(metafile.outputs).flatMap(file =>
    file.imports.filter(item => item.external && !item.path.startsWith('node:')).map(item => {
      const parts = item.path.split('/');
      return parts.slice(0, item.path.startsWith('@') ? 2 : 1).join('/');
    })))].sort();
  const runtime = Object.fromEntries(external.map(name => {
    if (!dependencies[name]) throw new Error(`Missing runtime dependency ${name}`);
    return [name, dependencies[name]];
  }));
  const exports = Object.fromEntries(Object.entries(manifest.exports).map(([name, path]) => [name, path.replace('./', './dist/')]));
  await writeFile(join(stage, 'package.json'), JSON.stringify({
    ...manifest, bin: { 'q-squad': './dist/cli.mjs' }, exports, files: ['dist'],
    engines: { node: '>=24' }, dependencies: runtime,
  }, null, 2));
  await copyFile('mcp/client/README.md', join(stage, 'README.md'));
  await copyFile('LICENSE', join(stage, 'LICENSE'));
  const { stdout } = await promisify(execFile)('npm', ['pack', '--json', '--ignore-scripts', '--cache', join(stage, 'cache'),
    '--pack-destination', output], { cwd: stage });
  const [packageFile] = JSON.parse(stdout);
  console.log(join(output, packageFile.filename));
} finally { await rm(stage, { recursive: true, force: true }); }
