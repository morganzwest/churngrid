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
    'A wrong type in a package',
    'packages/ledger/src/planted.ts',
    "export const planted: number = 'text';\n",
    'tsc -p .',
    'planted.ts(1,14): error TS2322',
  ],
  [
    'A name that only a browser has, in a package',
    'packages/ledger/src/planted.ts',
    'export const planted = () => window.location.href;\n',
    'tsc -p .',
    "Cannot find name 'window'",
  ],
  [
    'A wrong type in the console',
    'apps/console/app/planted.tsx',
    'export const Planted = () => <a href={5}>Here</a>;\n',
    'tsc -p apps/console',
    'planted.tsx(1,33): error TS2322',
  ],
  [
    'The words of one question on a screen',
    'apps/console/app/planted.tsx',
    'export const Planted = () => <p>Your customers may leave</p>;\n',
    'node scripts/words.mjs',
    'Use the words of the question',
  ],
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
    'A Python package with a known fault',
    'python/planted/uv.lock',
    'version = 1\n\n[[package]]\nname = "jinja2"\nversion = "2.4.1"\nsource = { registry = "https://pypi.org/simple" }\n',
    'node scripts/python-faults.mjs',
    'jinja2 2.4.1',
  ],
  [
    'An image with another digest in one file',
    'infra/images/planted.Dockerfile',
    `FROM postgres:18-alpine@sha256:${'0'.repeat(64)}\n`,
    'node scripts/digests.mjs',
    'postgres has to be the same',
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
  let made;
  const original = text === null ? spawnSync('git', ['show', `:./${path}`], { encoding: 'utf8' }).stdout : null;
  try {
    made = mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text ?? '{}\n');
    const result = spawnSync(command, { shell: true, encoding: 'utf8', env });
    const caught = result.status !== 0 && `${result.stdout}${result.stderr}`.includes(sign);
    console.log(`${caught ? 'caught' : 'MISSED'} ${name}`);
    if (!caught) missed++;
  } finally {
    if (original === null) rmSync(path, { force: true });
    else writeFileSync(path, original);
    if (made) rmSync(made, { recursive: true, force: true });
  }
}
process.exit(missed ? 1 : 0);
