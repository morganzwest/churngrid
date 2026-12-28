import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { objectServer } from './containers.ts';

/** Two empty buckets of their own on the shared storage server. */
export async function startObjects() {
  const port = await objectServer();
  const name = randomBytes(6).toString('hex');
  return {
    connection: { endpoint: `http://127.0.0.1:${port}`, region: 'local', keyId: 'made-up', secret: 'made-up' },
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

/** The real reader, on this machine. It believes tokens made with the other half of `publicKey`. */
export async function startReader(publicKey: string): Promise<{ address: string; stop(): Promise<void> }> {
  const project = resolve(import.meta.dirname, '../../../python/reader');
  const python = resolve(project, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const port = await freePort();
  const child: ChildProcess = spawn(python, ['-m', 'churngrid_reader'], {
    env: {
      ...process.env,
      CHURNGRID_TOKEN_PUBLIC_KEY: publicKey,
      CHURNGRID_HOST: '127.0.0.1',
      CHURNGRID_PORT: String(port),
      // Several browsers bring files at the same moment
      CHURNGRID_AT_ONCE: '6',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const address = `http://127.0.0.1:${port}`;
  for (let tries = 0; ; tries++) {
    if (await answers(`${address}/health`)) break;
    if (child.exitCode !== null || tries > 300) throw new Error('The reader did not start');
    await new Promise((done) => setTimeout(done, 100));
  }
  return {
    address,
    stop: () =>
      new Promise((done) => {
        child.once('exit', () => done());
        child.kill();
      }),
  };
}
