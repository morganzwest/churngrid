// Waits for a turn, then runs a command: `node scripts/turn.mjs pnpm check:network`. For what fills a computer or needs
// fixed ports, when several checkouts of this repository are tested on one machine. A turn ends with its process.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';

const PORTS = { databases: 53_008, browsers: 53_009 };
/** Waits until no other checkout has this turn. Gives back how to end it early. */
export async function turn(what) {
  const taken = () =>
    new Promise((done) => {
      const place = createServer();
      place.once('error', () => done(undefined));
      place.listen({ port: PORTS[what], host: '127.0.0.1', exclusive: true }, () => done(place));
    });
  const started = Date.now();
  let place = await taken();
  if (!place) console.error(`Waiting for another checkout to finish with its ${what}.`);
  for (; !place; place = await taken()) await new Promise((next) => setTimeout(next, 1500));
  if (Date.now() - started > 3000) console.error(`Waited ${((Date.now() - started) / 1000).toFixed(0)}s.`);
  return () => place.close();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await turn('browsers');
  const child = spawn(process.argv.slice(2).join(' '), { shell: true, stdio: 'inherit' });
  child.on('close', (status) => process.exit(status ?? 1));
}
