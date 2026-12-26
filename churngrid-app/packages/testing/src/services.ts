import { type ChildProcess, spawn } from 'node:child_process';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { GenericContainer, Wait } from 'testcontainers';

/** Object storage as in a real installation, empty. */
export async function startObjects() {
  const server = await new GenericContainer(
    'chrislusf/seaweedfs@sha256:99e4fa17c0e5e449e75faa67957a6216b4c342f9c5ab868474c25d5f028c3aef',
  )
    .withCommand([
      'server',
      '-dir=/data',
      '-s3',
      '-s3.port=8333',
      '-ip.bind=0.0.0.0',
      '-volume.max=20',
      '-master.volumeSizeLimitMB=64',
      '-master.telemetry=false',
      '-volume.preStopSeconds=0',
    ])
    .withExposedPorts(8333, 9333)
    .withWaitStrategy(
      Wait.forAll([Wait.forHttp('/cluster/healthz', 9333), Wait.forHttp('/', 8333).forStatusCodeMatching(() => true)]),
    )
    .start();
  return {
    connection: {
      endpoint: `http://${server.getHost()}:${server.getMappedPort(8333)}`,
      region: 'local',
      keyId: 'made-up',
      secret: 'made-up',
    },
    stop: async () => void (await server.stop()),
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
