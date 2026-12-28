// Puts each program into one file, so that an image holds Node, that file and nothing else.
import { cpSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
await build({
  entryPoints: {
    api: 'apps/api/src/api.ts',
    worker: 'apps/api/src/worker.ts',
    prepare: 'apps/api/src/prepare.ts',
    'first-owner': 'apps/api/src/first-owner.ts',
    backup: 'apps/backup/src/main.ts',
    guard: 'apps/guard/src/main.ts',
  },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  // Some libraries still ask for `require`, which a module does not have
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'warning',
});
cpSync('packages/db/migrations', 'dist/migrations', { recursive: true });
