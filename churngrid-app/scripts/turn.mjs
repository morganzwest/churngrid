// Waits for a turn, then runs a command: `node scripts/turn.mjs pnpm check:network`. For what fills a computer or needs
// fixed ports, when several checkouts of this repository are tested on one machine. A turn ends with its process.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

const PORT = 53_009;
const mine = () =>
  new Promise((done) => {
    const place = createServer();
    place.once('error', () => done(false));
    place.listen({ port: PORT, host: '127.0.0.1', exclusive: true }, () => done(true));
  });
const [command, ...args] = process.argv.slice(2);
const started = Date.now();
for (let said = false; !(await mine()); await new Promise((next) => setTimeout(next, 1500))) {
  if (!said) console.error('Waiting for another checkout to finish its turn.');
  said = true;
}
if (Date.now() - started > 3000) console.error(`Waited ${((Date.now() - started) / 1000).toFixed(0)}s.`);
const child = spawn([command, ...args].join(' '), { shell: true, stdio: 'inherit' });
child.on('close', (status) => process.exit(status ?? 1));
