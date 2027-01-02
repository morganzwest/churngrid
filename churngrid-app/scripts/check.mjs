// Runs the checks side by side and prints only what failed. `--fast` leaves out the ones that need Docker or the network.
// `--part=rest`, `--part=services:1/4` and `--part=browser:1/4` share all of them out between several machines.
import { spawn, spawnSync } from 'node:child_process';
import { globSync, mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { delimiter, dirname, resolve } from 'node:path';
import { readyServices } from './services.mjs';
import { turn } from './turn.mjs';

const fast = process.argv.includes('--fast');
const [, part, share, shares] = /^--part=(rest|services|browser)(?::(\d+)\/(\d+))?$/.exec(process.argv[2] ?? '') ?? [];
if (
  process.argv[2] &&
  !fast &&
  (!part || (part !== 'rest' && !(Number(share) >= 1 && Number(share) <= Number(shares))))
) {
  console.error('Give --fast, --part=rest, --part=services:1/4 or --part=browser:1/4, or nothing at all.');
  process.exit(1);
}
const has = (what) => !part || part === what;
const uv = (project, ...args) => ['node', 'scripts/uv.mjs', 'run', '--project', `python/${project}`, ...args];
const python = ['contract', 'service', 'reader'];
const each = (what, make) => Object.fromEntries(python.map((p) => [`${what}: ${p}`, uv(p, ...make(p))]));
const checks = {
  'Formatting and lint': ['biome', 'ci', '--error-on-warnings', '.'],
  Types: ['tsc', '-p', '.'],
  'Types: console': ['tsc', '-p', 'apps/console'],
  Boundaries: ['depcruise', 'packages', 'apps', '--config', '.dependency-cruiser.cjs', '--output-type', 'err'],
  'Unused code': ['knip'],
  'No personal details': ['node', '../scripts/check-public.mjs'],
  'Threat table': ['node', 'scripts/threats.mjs'],
  'Links and commands of the pages': ['node', 'scripts/pages.mjs', '..'],
  'Words of one question': ['node', 'scripts/words.mjs'],
  'One digest for each image': ['node', 'scripts/digests.mjs'],
  'Planted secrets': ['secretlint', '"**/*"'],
  'Generated contract': ['node', 'packages/contract/generate.ts', '--check'],
  'Programs build': ['node', 'scripts/build.mjs'],
  ...each('Python formatting', (p) => ['ruff', 'format', '--check', `python/${p}`]),
  ...each('Python lint, and no pickle', (p) => ['ruff', 'check', `python/${p}`]),
  'Python tests: contract': uv('contract', 'pytest', 'python/contract'),
  'Python tests: service': uv('service', 'pytest', 'python/service'),
  'Python tests: reader': uv('reader', 'pytest', '-c', 'python/reader/pyproject.toml', 'python/reader'),
  'Contract, token, guard, email, accounting and backup tests': [
    'vitest',
    'run',
    'apps/backup',
    'apps/api/test/settings.test.ts',
    'apps/api/test/first-run.test.ts',
    'apps/api/test/post.test.ts',
    'apps/api/test/installation.test.ts',
    'apps/api/test/install.test.ts',
    'packages/mail',
    'packages/contract',
    'packages/tokens',
    'packages/egress',
    'packages/books',
  ],
  'Interface and sample tests': ['vitest', 'run', 'packages/ui', 'packages/testing'],
  'Privacy and report rules': ['vitest', 'run', 'packages/privacy/test/plain', 'packages/reports/test/plain'],
  'Console in a browser': [
    'node',
    'scripts/turn.mjs',
    'pnpm',
    '--filter',
    '@churngrid/console',
    'exec',
    'playwright',
    'test',
  ],
};
// One after another, because they share a small database server. Other checkouts wait: some of these tests measure time
const withDocker = fast
  ? {}
  : {
      'Database, audit and vault tests': ['vitest', 'run', 'packages/db', 'packages/ledger', 'packages/vault'],
      'Accounts tests': ['vitest', 'run', 'packages/auth'],
      'API tests': ['vitest', 'run', 'apps/api'],
      'Queue tests': ['vitest', 'run', 'packages/queue'],
      'Reader, shut in on Linux': ['node', 'scripts/reader-test.mjs'],
      'Storage, key, webhook, outside service and action tests': [
        'vitest',
        'run',
        'packages/storage',
        'packages/keys',
        'packages/webhooks',
        'packages/enrich',
        'packages/actions',
        'packages/hubspot',
        'packages/notifications',
      ],
      'Sources tests': ['vitest', 'run', 'packages/sources'],
      'Settings, data map and recipe tests': [
        'vitest',
        'run',
        'packages/settings',
        'packages/maps',
        'packages/recipes',
      ],
      'Training and versions tests': ['vitest', 'run', 'packages/models'],
      'Scoring, data health and digest tests': [
        'vitest',
        'run',
        'packages/scores',
        'packages/health',
        'packages/digest',
        'packages/privacy',
      ],
      'Forecast, monitoring, “Did it work?” and monthly report tests': [
        'vitest',
        'run',
        'packages/watching',
        'packages/reports',
      ],
    };
// A package whose tests nobody runs looks just like one whose tests pass
const named = Object.values({ ...checks, ...withDocker }).flat();
const left = globSync('{apps,packages}/*/test')
  .map((folder) => dirname(folder).replaceAll('\\', '/'))
  .filter((folder) => !named.includes(folder));
if (!fast && left.length > 0) {
  console.error(`No check runs the tests of ${left.join(', ')}. Add them to scripts/check.mjs.`);
  process.exit(1);
}
if (!fast) {
  checks['Known faults in packages'] = ['pnpm', 'audit', '--audit-level', 'moderate'];
  checks['Known faults in Python packages'] = ['node', 'scripts/python-faults.mjs'];
}
const alone = fast || part === 'rest';
const missing = alone ? undefined : readyServices();
if (missing) {
  console.error(missing);
  process.exit(1);
}
// Before the tests, which have limits of their own
if (!alone && spawnSync(process.execPath, ['packages/testing/src/images.ts'], { stdio: 'inherit' }).status !== 0)
  process.exit(1);

const env = { ...process.env, NO_COLOR: '1', CHURNGRID_TURN: 'taken' };
const path = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
env[path] = `${resolve('node_modules/.bin')}${delimiter}${env[path]}`;
const started = Date.now();
// On GitHub, where the slowest check takes about ten. Without it one that hangs is stopped with its job, and says nothing.
// Elsewhere a check may be waiting for another checkout
const LIMIT_MINUTES = process.env.GITHUB_ACTIONS ? 15 : undefined;
const run = ([command, ...args]) =>
  new Promise((done) => {
    const at = Date.now();
    let output = '';
    const finish = (ok) => {
      clearTimeout(limit);
      done({ ok, output, seconds: (Date.now() - at) / 1000 });
    };
    // With a limit it leads a group of its own, so that everything it started can be stopped too
    const child = spawn([command, ...args].join(' '), { shell: true, env, detached: Boolean(LIMIT_MINUTES) });
    const limit =
      LIMIT_MINUTES &&
      setTimeout(() => {
        output += `\nStopped, because it had not ended after ${LIMIT_MINUTES} minutes. Above is what it said until then.\n`;
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // All of it has ended, and something that left the group still holds on to the output
        }
        finish(false);
      }, LIMIT_MINUTES * 60_000);
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text) => {
        output += text;
      });
    child.on('close', (status) => finish(status === 0));
  });

// Some tests measure time, and would fail on a machine that is asked to do everything at once.
// The browsers fill a machine by themselves, so they come after everything else
const BROWSERS = 'Console in a browser';
const browsers = [...checks[BROWSERS], ...(part === 'browser' ? [`--shard=${share}/${shares}`] : [])];
delete checks[BROWSERS];
const waiting = has('rest') ? Object.entries(checks).reverse() : [];
const services = Object.entries(withDocker).filter((_, i) => part !== 'services' || i % shares === share - 1);
const results = [];
const next = async (from = waiting) => {
  for (let check = from.shift(); check; check = from.shift()) {
    const [name, command] = check;
    const result = await run(command);
    console.log(`${result.ok ? 'ok    ' : 'FAILED'} ${name} (${result.seconds.toFixed(1)}s)`);
    results.push({ name, ...result });
  }
};
const lanes = Math.max(3, Math.min(5, Math.floor(availableParallelism() / 2)));
const databases = async () => {
  if (fast || !has('services')) return;
  const end = await turn();
  await next(services);
  end();
};
const beside = async () => {
  const end = await turn('checks');
  await Promise.all(Array.from({ length: lanes }, () => next()));
  end();
};
await Promise.all([databases(), beside()]);
// They use the whole product, with its databases
if (!fast && has('browser')) await next([[BROWSERS, browsers]]);
const failed = results.filter((r) => !r.ok);
if (failed.length) mkdirSync('test-results', { recursive: true });
for (const r of failed) {
  const all = `test-results/${r.name.toLowerCase().replaceAll(/\W+/g, '-')}.txt`;
  writeFileSync(all, r.output);
  console.log(`\n--- ${r.name} (all of it: ${all}) ---\n${r.output.trim().slice(-6000)}`);
}
console.log(
  `\n${results.length - failed.length} of ${results.length} checks passed in ${((Date.now() - started) / 1000).toFixed(0)}s`,
);
process.exit(failed.length ? 1 : 0);
