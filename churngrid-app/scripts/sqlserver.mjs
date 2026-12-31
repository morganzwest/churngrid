// The tests against a real SQL Server: `pnpm check:sqlserver`. It needs 2 GB, so `pnpm check` leaves them out.
import { spawn, spawnSync } from 'node:child_process';
import { readyServices } from './services.mjs';
import { turn } from './turn.mjs';

const missing = readyServices();
if (missing) {
  console.error(missing);
  process.exit(1);
}
await turn();
const images = ['packages/testing/src/images.ts', 'sqlserver', 'postgres', 'objects'];
if (spawnSync(process.execPath, images, { stdio: 'inherit' }).status !== 0) process.exit(1);
const env = { ...process.env, SQL_SERVER: '1', CHURNGRID_TURN: 'taken' };
const child = spawn('pnpm vitest run packages/sources/test/sqlserver.test.ts', { shell: true, stdio: 'inherit', env });
child.on('close', (status) => process.exit(status ?? 1));
