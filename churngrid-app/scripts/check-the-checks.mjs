// A check that never fails is worth nothing. This plants one fault of each kind and makes sure it is caught.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, resolve } from 'node:path';

const key = ['AK', 'IA', 'Q3EGRX7DKFM2VBTN'].join('');
const secret = ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYq3Zk8vLmNs'].join('/');
const faults = [
  [
    'A package that opens its own database connection',
    'packages/ledger/src/planted.ts',
    "import postgres from 'postgres';\nexport const planted = postgres;\n",
    'depcruise packages --config .dependency-cruiser.cjs',
    'only-db-opens',
  ],
  [
    'A package that connects to the outside',
    'packages/ledger/src/planted.ts',
    "import { request } from 'node:https';\nexport const planted = request;\n",
    'depcruise packages --config .dependency-cruiser.cjs',
    'only-egress',
  ],
  [
    'A call to fetch',
    'packages/ledger/src/planted.ts',
    "export const planted = () => fetch('https://example.com');\n",
    'biome ci packages',
    'SEC-20',
  ],
  ...['select', 'input'].map((name) => [
    `A browser's own ${name} on a screen`,
    'apps/console/app/planted.tsx',
    `export const Planted = () => <${name} />;\n`,
    'biome ci apps/console',
    'from @churngrid/ui',
  ]),
  [
    'A secret in a file',
    'packages/ledger/src/planted.ts',
    `export const id = '${key}';\nexport const AWS_SECRET_ACCESS_KEY = '${secret}';\n`,
    'secretlint packages/ledger/src/planted.ts',
    'AWS',
  ],
  [
    'import pickle',
    'python/contract/churngrid_contract/planted.py',
    'import pickle\n\nprint(pickle)\n',
    'node scripts/uv.mjs run --project python/contract ruff check python',
    'SEC-30',
  ],
  [
    'A contract changed without generating',
    'packages/contract/generated/contract.schema.json',
    null,
    'node packages/contract/generate.ts --check',
    'Out of date',
  ],
];
const env = { ...process.env, NO_COLOR: '1' };
const pathName = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
env[pathName] = `${resolve('node_modules/.bin')}${delimiter}${env[pathName]}`;
let missed = 0;
for (const [name, path, text, command, sign] of faults) {
  const original = text === null ? spawnSync('git', ['show', `:${path}`], { encoding: 'utf8' }).stdout : null;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text ?? '{}\n');
    const result = spawnSync(command, { shell: true, encoding: 'utf8', env });
    const caught = result.status !== 0 && `${result.stdout}${result.stderr}`.includes(sign);
    console.log(`${caught ? 'caught' : 'MISSED'} ${name}`);
    if (!caught) missed++;
  } finally {
    if (original === null) rmSync(path, { force: true });
    else writeFileSync(path, original);
  }
}
process.exit(missed ? 1 : 0);
