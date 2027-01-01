// Waits for a turn, then runs a command: `node scripts/turn.mjs pnpm check:network`. For what uses Docker, fills a
// computer or needs fixed ports, when several checkouts of this repository are tested on one machine. A turn ends with its process.
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Whoever holds the port has the turn. One is for everything that uses Docker, the other for checks that fill a computer.
 * Below 32768, where Linux begins to hand out ports for outgoing connections, which would look like a turn.
 */
const PORTS = { docker: 23_008, checks: 23_007 };
/** Who waits has a file here, named after the moment it came. */
const queueOf = (what) => join(tmpdir(), what === 'docker' ? 'churngrid-turn' : `churngrid-turn-${what}`);
function isFirst(queue, ticket) {
  // Whoever stopped waiting no longer writes theirs
  const waits = (name) => Date.now() - (statSync(join(queue, name), { throwIfNoEntry: false })?.mtimeMs ?? 0) < 15_000;
  return readdirSync(queue).sort().find(waits) === ticket;
}
/** Waits until the turn is free, first come, first served. Gives back how to end it early. */
export async function turn(what = 'docker') {
  const queue = queueOf(what);
  const taken = () =>
    new Promise((done) => {
      const place = createServer();
      place.once('error', () => done(undefined));
      place.listen({ port: PORTS[what], host: '127.0.0.1', exclusive: true }, () => done(place));
    });
  const started = Date.now();
  const ticket = `${started}-${process.pid}`;
  mkdirSync(queue, { recursive: true });
  let place;
  for (let told = false; ; told = true) {
    writeFileSync(join(queue, ticket), '');
    if (isFirst(queue, ticket)) place = await taken();
    if (place) break;
    if (!told)
      console.error(
        `Waiting for another checkout to finish with its ${what === 'docker' ? 'use of Docker' : 'checks'}.`,
      );
    await new Promise((next) => setTimeout(next, 1500));
  }
  rmSync(join(queue, ticket), { force: true });
  if (Date.now() - started > 3000) console.error(`Waited ${((Date.now() - started) / 1000).toFixed(0)}s.`);
  return () => place.close();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await turn();
  const env = { ...process.env, CHURNGRID_TURN: 'taken' };
  const child = spawn(process.argv.slice(2).join(' '), { shell: true, stdio: 'inherit', env });
  child.on('close', (status) => process.exit(status ?? 1));
}
