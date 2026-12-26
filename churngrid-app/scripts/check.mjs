// Runs every check at once and prints only what failed. `--fast` leaves out the ones that need Docker or the network.
import { spawn } from 'node:child_process';
import { delimiter, resolve } from 'node:path';

const fast = process.argv.includes('--fast');
const uv = (...args) => ['node', 'scripts/uv.mjs', 'run', '--project', 'python/contract', ...args];
const checks = {
  'Formatting and lint': ['biome', 'ci', '--error-on-warnings', '.'],
  Types: ['tsc', '-p', '.'],
  Boundaries: ['depcruise', 'packages', '--config', '.dependency-cruiser.cjs', '--output-type', 'err'],
  'Unused code': ['knip'],
  'No personal details': ['node', 'scripts/check-public.mjs'],
  'Planted secrets': ['secretlint', '"**/*"'],
  'Generated contract': ['node', 'packages/contract/generate.ts', '--check'],
  'Python formatting': uv('ruff', 'format', '--check', 'python'),
  'Python lint, and no pickle': uv('ruff', 'check', 'python'),
  'Python tests': uv('pytest', 'python/contract'),
  'Contract, token and guard tests': ['vitest', 'run', 'packages/contract', 'packages/tokens', 'packages/egress'],
  ...(fast
    ? {}
    : {
        'Database, audit and vault tests': ['vitest', 'run', 'packages/db', 'packages/ledger', 'packages/vault'],
        'Storage tests': ['vitest', 'run', 'packages/storage'],
        'Known faults in packages': ['pnpm', 'audit', '--audit-level', 'moderate'],
      }),
};

const env = { ...process.env, NO_COLOR: '1' };
const path = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
env[path] = `${resolve('node_modules/.bin')}${delimiter}${env[path]}`;
const started = Date.now();
const run = ([command, ...args]) =>
  new Promise((done) => {
    const at = Date.now();
    let output = '';
    const child = spawn([command, ...args].join(' '), { shell: true, env });
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text) => {
        output += text;
      });
    child.on('close', (status) => done({ ok: status === 0, output, seconds: (Date.now() - at) / 1000 }));
  });

const results = await Promise.all(
  Object.entries(checks).map(async ([name, command]) => {
    const result = await run(command);
    console.log(`${result.ok ? 'ok    ' : 'FAILED'} ${name} (${result.seconds.toFixed(1)}s)`);
    return { name, ...result };
  }),
);
const failed = results.filter((r) => !r.ok);
for (const r of failed) console.log(`\n--- ${r.name} ---\n${r.output.trim().slice(-6000)}`);
console.log(
  `\n${results.length - failed.length} of ${results.length} checks passed in ${((Date.now() - started) / 1000).toFixed(0)}s`,
);
process.exit(failed.length ? 1 : 0);
