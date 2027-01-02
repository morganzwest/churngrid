import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { OBJECT_KEY, objectServer } from './containers.ts';
import { stopIfFails } from './together.ts';

/** Two empty buckets of their own on the shared storage server. */
export async function startObjects() {
  const port = await objectServer();
  const name = randomBytes(6).toString('hex');
  return {
    connection: { endpoint: `http://127.0.0.1:${port}`, region: 'local', ...OBJECT_KEY },
    buckets: { files: `files-${name}`, anchors: `anchors-${name}` },
  };
}

const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer().once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

const answers = (address: string) =>
  new Promise<boolean>((done) => {
    const asked = get(address, (answer) => {
      answer.resume();
      done(answer.statusCode === 200);
    });
    asked.on('error', () => done(false));
  });

const APP = resolve(import.meta.dirname, '../../..');
/**
 * The real reader, on this machine. It believes tokens made with the other half of `publicKey`, and trusts `authority`
 * as if it were one that everybody knows.
 */
export const startReader = (publicKey: string, authority = '') =>
  startService(`${APP}/python/reader`, 'churngrid_reader', publicKey, authority);
/** The real engine, from the folder beside this one. */
export const startEngine = (publicKey: string) =>
  startService(`${APP}/../churngrid-engine`, 'churngrid_engine', publicKey);

/** How long a service may take to end by itself once it is asked to, also on a computer that is busy. */
const TO_END = 10_000;
/** Ends the process, and always comes back. One that will not end is killed, and the output of the tests says so. */
export async function end(child: ChildProcess, name: string, patience = TO_END): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((done) => {
    const late = setTimeout(() => {
      process.stderr.write(`${name} was killed, because it had not ended ${patience / 1000}s after it was asked to\n`);
      child.kill('SIGKILL');
      done();
    }, patience);
    child.once('exit', () => {
      clearTimeout(late);
      done();
    });
    child.kill();
  });
}

async function startService(project: string, module: string, publicKey: string, authority = '') {
  const python = resolve(project, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const port = await freePort();
  const trusted = join(tmpdir(), `churngrid-authority-${port}.pem`);
  if (authority) await writeFile(trusted, authority);
  const child: ChildProcess = spawn(python, ['-m', module], {
    env: {
      ...process.env,
      CHURNGRID_TOKEN_PUBLIC_KEY: publicKey,
      CHURNGRID_HOST: '127.0.0.1',
      CHURNGRID_PORT: String(port),
      // Several browsers bring files at the same moment
      CHURNGRID_AT_ONCE: '6',
      ...(authority ? { SSL_CERT_FILE: trusted } : {}),
    },
    // Passed on below. Vitest waits until nobody holds its own output any more, so a service that had it and was left
    // over would keep the tests from ever ending
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr?.on('data', (said) => process.stderr.write(said));
  // For a program that fails while it starts, such as the one behind the browser tests
  const last = () => child.kill('SIGKILL');
  process.once('exit', last);
  let ours = false;
  child.on('exit', (code) => {
    process.off('exit', last);
    // Otherwise every test after it fails without a word about why
    if (!ours) process.stderr.write(`${module} ended by itself at ${new Date().toISOString()}, with code ${code}\n`);
  });
  const address = `http://127.0.0.1:${port}`;
  // A test may have stopped it before the end
  const stop = async () => {
    ours = true;
    await end(child, module);
    await rm(trusted, { force: true });
  };
  return stopIfFails([{ stop }], async () => {
    for (let tries = 0; ; tries++) {
      if (await answers(`${address}/health`)) break;
      if (child.exitCode !== null || tries > 300) throw new Error(`${module} did not start`);
      await new Promise((done) => setTimeout(done, 100));
    }
    return { address, stop };
  });
}
