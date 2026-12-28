// Waits for a turn, then runs a command: `node scripts/turn.mjs pnpm check:network`. For what fills a computer or needs
// fixed ports, when several checkouts of this repository are tested on one machine. A turn ends with its process.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';

/** A port for each place. Two checkouts may use their databases at once, and one its browsers, which fill a computer. */
const PORTS = { databases: [53_008, 53_007], browsers: [53_009] };
/** Waits until there is a place. Gives back how to end it early. */
export async function turn(what) {
  const at = (port) =>
    new Promise((done) => {
      const place = createServer();
      place.once('error', () => done(undefined));
      place.listen({ port, host: '127.0.0.1', exclusive: true }, () => done(place));
    });
  const taken = async () => {
    for (const port of PORTS[what]) {
      const place = await at(port);
      if (place) return place;
    }
  };
  const started = Date.now();
  let place = await taken();
  if (!place) console.error(`Waiting for other checkouts to finish with their ${what}.`);
  for (; !place; place = await taken()) await new Promise((next) => setTimeout(next, 1500));
  if (Date.now() - started > 3000) console.error(`Waited ${((Date.now() - started) / 1000).toFixed(0)}s.`);
  return () => place.close();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await turn('browsers');
  const child = spawn(process.argv.slice(2).join(' '), { shell: true, stdio: 'inherit' });
  child.on('close', (status) => process.exit(status ?? 1));
}
