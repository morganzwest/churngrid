// The reader and the engine run as programs of their own, in tests and with `pnpm try`. This installs what they need.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
/** Gives what is wrong, if anything is. Takes a moment when there is nothing to do. */
export function readyServices() {
  const engine = resolve(root, '../churngrid-engine');
  if (!existsSync(engine)) return 'The churngrid-engine repository has to be beside this one.';
  for (const project of [resolve(root, 'python/reader'), engine]) {
    const args = [resolve(root, 'scripts/uv.mjs'), 'sync', '--quiet', '--frozen', '--project', project];
    const { status } = spawnSync(process.execPath, args, { stdio: ['ignore', 'ignore', 'inherit'] });
    if (status !== 0) return `What ${project} needs could not be installed.`;
  }
  return undefined;
}
