// Runs every check at once
import { spawnSync } from 'node:child_process';

const uv = (...args) => ['scripts/uv.mjs', 'run', ...args];
const checks = {
  Formatting: uv('ruff', 'format', '--check', '.'),
  'Lint, no pickle and no way out': uv('ruff', 'check', '.'),
  Boundaries: uv('lint-imports'),
  Tests: uv('pytest', '-n', '4', '--dist', 'loadfile'),
  'No personal details': ['scripts/check-public.mjs'],
};
let failed = 0;
for (const [name, args] of Object.entries(checks)) {
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  console.log(`${r.status === 0 ? 'ok    ' : 'FAILED'} ${name}`);
  if (r.status !== 0) { failed++; console.log(`${r.stdout}${r.stderr}`.trim()); }
}
process.exit(failed ? 1 : 0);
