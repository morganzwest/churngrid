// Puts each program into one file, so that an image holds Node, that file and nothing else.
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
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
  // Some libraries still ask for `require`, which a module does not have. The name is one that none of them uses itself
  banner: {
    js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);",
  },
  logLevel: 'warning',
  // Beside its program there is no file of letters to read, and it has the same inside for browsers
  plugins: [
    {
      name: 'letters',
      setup: ({ onResolve }) =>
        onResolve({ filter: /^#binary-trie$/ }, ({ resolveDir }) => ({
          path: join(resolveDir, 'binaryTrie.browser.js'),
        })),
    },
  ],
});
// The letters of the monthly report
for (const file of ['400Regular/HankenGrotesk_400Regular.ttf', '700Bold/HankenGrotesk_700Bold.ttf'])
  cpSync(`packages/reports/node_modules/@expo-google-fonts/hanken-grotesk/${file}`, `dist/fonts/${file}`);
cpSync('packages/db/migrations', 'dist/migrations', { recursive: true });
