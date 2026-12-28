/**
 * The few servers that tests cannot do without. There is at most one of each for a checkout, whatever runs at the same
 * time, and each has little memory and one processor. They go away by themselves a few minutes after the last test.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { generate } from 'selfsigned';

/** The name in the certificate of a customer's database. Only a test's guard can find it. */
export const THEIR_HOST = 'db.harbour.example';
export const PASSWORD = 'made-up';
const POSTGRES = 'postgres:18-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5';
const OLD_POSTGRES = 'postgres:13-alpine';
const OBJECTS = 'chrislusf/seaweedfs@sha256:99e4fa17c0e5e449e75faa67957a6216b4c342f9c5ab868474c25d5f028c3aef';
const VAULT = 'hashicorp/vault:1.21';

/** A git worktree has servers of its own, so that two pieces of work do not wait for each other. */
const root = join(import.meta.dirname, '..', '..', '..');
const own = lstatSync(join(root, '.git'), { throwIfNoEntry: false })?.isFile()
  ? `-${createHash('sha256').update(root).digest('hex').slice(0, 6)}`
  : '';
const named = (what: string) => `churngrid-test-${what}${own}`;

const docker = (...args: string[]) =>
  new Promise<{ ok: boolean; said: string }>((done, fail) => {
    const child = spawn('docker', args, { windowsHide: true });
    let said = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text) => {
        said += text;
      });
    child.on('error', fail);
    child.on('close', (status) => done({ ok: status === 0, said: said.trim() }));
  });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Ends the container once nobody has been connected to `port` for three minutes. */
const untilUnused = (command: string, port: number) => `${command} &
server=$! idle=0
trap 'kill $server; exit' TERM INT
while kill -0 $server 2>/dev/null && [ $idle -lt 12 ]; do
  sleep 15 & wait $!
  if cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | grep -q ':${port.toString(16).toUpperCase().padStart(4, '0')} [0-9A-F]*:[0-9A-F]* 01 '
  then idle=0; else idle=$((idle + 1)); fi
done`;

interface Wanted {
  name: string;
  image: string;
  memory: string;
  options: string[];
  command: string;
  /** Whose connections keep it alive. */
  watch: number;
  /** Which of its ports to use, and on which container they are published. */
  port: number;
  on?: string;
  ready(port: number, name: string): Promise<boolean>;
}
/** Starts it if it is not there yet, and gives back its port on this computer. */
async function shared(w: Wanted): Promise<number> {
  const until = Date.now() + 85_000;
  for (let said = ''; Date.now() < until; await pause(300)) {
    const found = await docker('port', w.on ?? w.name, String(w.port));
    const port = Number(found.said.match(/^127\.0\.0\.1:(\d+)/m)?.[1]);
    const runs = w.on ? (await docker('container', 'inspect', w.name)).ok : found.ok;
    if (runs) {
      if (port && (await w.ready(port, w.name))) return port;
      continue;
    }
    // Somebody else may start it at the same moment. The name is only free for one of them
    const limits = ['--memory', w.memory, '--memory-swap', w.memory, '--cpus', '1'];
    const started = await docker(
      ...['run', '--detach', '--rm', '--name', w.name, ...limits, ...w.options],
      ...['--entrypoint', 'sh', w.image, '-c', untilUnused(w.command, w.watch)],
    );
    if (!started.ok && !/already in use|No such container|removal/i.test(started.said)) {
      if (started.said === said) throw new Error(`${w.name} did not start: ${started.said.slice(-400)}`);
      said = started.said;
    }
  }
  throw new Error(`${w.name} was not ready in time`);
}

const DATABASE = named('postgres');
const LEAN =
  '-c fsync=off -c synchronous_commit=off -c full_page_writes=off -c shared_buffers=32MB -c max_connections=200 -c max_wal_size=256MB -c autovacuum_max_workers=1';

async function postgresAt(name: string, image: string, memory: string, ports: number[]): Promise<number> {
  const pair = await generate([{ name: 'commonName', value: THEIR_HOST }], {
    keyType: 'ec',
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: THEIR_HOST }] }],
  });
  return shared({
    name,
    image,
    memory,
    options: [
      ...ports.flatMap((p) => ['--publish', `127.0.0.1::${p}`]),
      ...['--env', `POSTGRES_PASSWORD=${PASSWORD}`, '--env', `CERT=${pair.cert}`, '--env', `KEY=${pair.private}`],
    ],
    command: `echo "$CERT" > /tmp/own.crt; echo "$KEY" > /tmp/own.key; chown postgres /tmp/own.*; chmod 600 /tmp/own.key
docker-entrypoint.sh postgres ${LEAN} -c ssl=on -c ssl_cert_file=/tmp/own.crt -c ssl_key_file=/tmp/own.key`,
    watch: 5432,
    port: 5432,
    // Over the network, because while it sets itself up it only listens inside
    ready: async (_, name) => (await docker('exec', name, 'pg_isready', '-q', '-h', '127.0.0.1')).ok,
  });
}

const OBJECT_PORT = 8333;
export const postgresServer = () => postgresAt(DATABASE, POSTGRES, '320m', [5432, OBJECT_PORT]);
export const oldPostgresServer = () => postgresAt(named('postgres-13'), OLD_POSTGRES, '192m', [5432]);

/** Object storage. Whoever uses it uses the database too, so both share one network and go away together. */
export async function objectServer(): Promise<number> {
  await postgresServer();
  return shared({
    name: named('objects'),
    image: OBJECTS,
    memory: '224m',
    options: ['--network', `container:${DATABASE}`, '--env', 'GOMAXPROCS=1', '--env', 'GOMEMLIMIT=140MiB'],
    command: `weed server -dir=/data -s3 -s3.port=${OBJECT_PORT} -ip.bind=0.0.0.0 -volume.max=0 -master.volumeSizeLimitMB=64 -master.telemetry=false -volume.preStopSeconds=0`,
    watch: 5432,
    port: OBJECT_PORT,
    on: DATABASE,
    ready: async (port, name) =>
      (await docker('exec', name, 'wget', '-qO-', 'http://127.0.0.1:9333/cluster/healthz')).ok && (await answers(port)),
  });
}

export const vaultServer = () =>
  shared({
    name: named('vault'),
    image: VAULT,
    memory: '192m',
    options: ['--publish', '127.0.0.1::8200', '--cap-add', 'IPC_LOCK'],
    command: `vault server -dev -dev-root-token-id=${PASSWORD} -dev-listen-address=0.0.0.0:8200`,
    watch: 8200,
    port: 8200,
    ready: answers,
  });

/** Whether it speaks HTTP yet, whatever it says. */
const answers = (port: number) =>
  new Promise<boolean>((done) => {
    const line = createConnection(port, '127.0.0.1', () => line.write('GET / HTTP/1.0\r\n\r\n'));
    line.setTimeout(2000, () => line.destroy());
    line.once('data', () => {
      done(true);
      line.destroy();
    });
    line.on('error', () => {}).on('close', () => done(false));
  });
