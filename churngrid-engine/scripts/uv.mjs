// Runs uv, the Python package manager. Uses the one on the PATH, or installs one inside this folder and nowhere else.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '0.14.0';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
const inTools = (name) => join(root, '.tools', windows ? `Scripts/${name}.exe` : `bin/${name}`);
const run = (command, args) => spawnSync(command, args, { stdio: 'inherit' });

let uv = 'uv';
if (spawnSync(uv, ['--version'], { stdio: 'ignore' }).status !== 0) {
  uv = inTools('uv');
  if (!existsSync(uv)) {
    const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0);
    if (!python) throw new Error('Install Python 3.13 or newer, then try again.');
    run(python, ['-m', 'venv', join(root, '.tools')]);
    run(inTools('python'), ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', `uv==${VERSION}`]);
  }
}
const result = run(uv, process.argv.slice(2));
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
