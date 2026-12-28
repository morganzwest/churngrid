// The reader's tests on Linux, locked up as it is in a real installation. Only there can a program be shut in.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const run = (...args) => {
  const { status } = spawnSync('docker', args, { stdio: 'inherit' });
  if (status) process.exit(status);
};
run(
  ...[
    'build',
    '--quiet',
    '--target',
    'tests',
    '--tag',
    'churngrid-reader-tests',
    '--file',
    'infra/images/python.Dockerfile',
  ],
  ...['--build-context', 'project=python/reader', '--build-context', 'shared=python'],
  ...[
    '--build-arg',
    'HOME_FOLDER=churngrid-app/python/reader',
    '--build-arg',
    'MODULE=churngrid_reader',
    'infra/images',
  ],
);
run(
  ...['run', '--rm', '--network', 'none', '--read-only', '--tmpfs', '/tmp:size=3g', '--memory', '5g', '--cpus', '2'],
  ...['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--env', 'CHURNGRID_LARGE'],
  // The examples of tidied IDs and names, which the reader and the engine share
  ...['--volume', `${resolve('packages/contract/src')}:/src/churngrid-app/packages/contract/src:ro`],
  ...['churngrid-reader-tests', '/env/bin/python', '-B', '-m', 'pytest', '-p', 'no:cacheprovider'],
  ...(process.argv.length > 2 ? process.argv.slice(2) : ['tests']),
);
