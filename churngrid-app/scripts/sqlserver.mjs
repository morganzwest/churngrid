// The tests against a real SQL Server: `pnpm check:sqlserver`. It needs 2 GB, so `pnpm check` leaves them out.
import { spawn } from 'node:child_process';
import { turn } from './turn.mjs';

await turn();
const env = { ...process.env, SQL_SERVER: '1', CHURNGRID_TURN: 'taken' };
const child = spawn('pnpm vitest run packages/sources/test/sqlserver.test.ts', { shell: true, stdio: 'inherit', env });
child.on('close', (status) => process.exit(status ?? 1));
