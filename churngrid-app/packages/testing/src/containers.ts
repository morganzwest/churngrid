/**
 * The few servers that tests cannot do without. There is at most one of each for a checkout, whatever runs at the same
 * time, and each has little memory and one processor. They go away by themselves a minute or so after the last test.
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
const MYSQL = 'mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea';
const MARIADB = 'mariadb:11.4@sha256:a106fece95d9c406df814614fb6c7922df0687a04b38810c794223e12758eca0';
const SQL_SERVER =
  'mcr.microsoft.com/mssql/server:2022-latest@sha256:aa8b3d8c1fcfbc2613c30c9f47df4cdb83cca7d1af3793809be23d9268dc8aff';
const OBJECTS = 'chrislusf/seaweedfs@sha256:99e4fa17c0e5e449e75faa67957a6216b4c342f9c5ab868474c25d5f028c3aef';
const VAULT = 'hashicorp/vault:1.21';

/** A git worktree has servers of its own, so that two pieces of work do not wait for each other. */
const root = join(import.meta.dirname, '..', '..', '..');
const own = lstatSync(join(root, '.git'), { throwIfNoEntry: false })?.isFile()
  ? `-${createHash('sha256').update(root).digest('hex').slice(0, 6)}`
  : '';
const named = (what: string) => `churngrid-test-${what}${own}`;

const docker = (...args: string[]) => dockerWith('', ...args);
const dockerWith = (input: string, ...args: string[]) =>
  new Promise<{ ok: boolean; said: string }>((done, fail) => {
    const child = spawn('docker', args, { windowsHide: true });
    let said = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text) => {
        said += text;
      });
    child.on('error', fail);
    child.on('close', (status) => done({ ok: status === 0, said: said.trim() }));
    child.stdin.end(input);
  });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Ends the container once nobody has been connected to `port` for a minute. */
const untilUnused = (command: string, port: number) => `${command} &
server=$! idle=0
trap 'kill $server; exit' TERM INT
while kill -0 $server 2>/dev/null && [ $idle -lt 4 ]; do
  sleep 15 & wait $!
  if cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | grep -q ':${port.toString(16).toUpperCase().padStart(4, '0')} [0-9A-F]*:[0-9A-F]* 01 '
  then idle=0; else idle=$((idle + 1)); fi
done`;

interface Wanted {
  name: string;
  image: string;
  memory: string;
  /** How much of a processor, if not all of one. */
  processor?: string;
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
    const limits = ['--memory', w.memory, '--memory-swap', w.memory, '--cpus', w.processor ?? '1'];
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

/** A certificate that somebody made for their own database, and signed themselves. */
export const ownCertificate = (keyType: 'ec' | 'rsa' = 'ec', names = [THEIR_HOST]) =>
  generate([{ name: 'commonName', value: THEIR_HOST }], {
    keyType,
    extensions: [{ name: 'subjectAltName', altNames: names.map((value) => ({ type: 2, value })) }],
  });
export const strangersCertificate = async () => (await ownCertificate()).cert;

async function postgresAt(name: string, image: string, memory: string, ports: number[]): Promise<number> {
  const pair = await ownCertificate();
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

/** MySQL and MariaDB, as small as they go. Neither is worth keeping, so nothing waits for a disk. */
const SMALL =
  '--performance-schema=OFF --skip-log-bin --skip-name-resolve --max-connections=60 --innodb-buffer-pool-size=48M --innodb-flush-log-at-trx-commit=0 --innodb-doublewrite=0 --connect-timeout=7200';
const FAMILY = {
  mysql: {
    name: named('mysql'),
    image: MYSQL,
    server: 'mysqld --mysqlx=OFF',
    client: 'mysql',
    admin: 'mysqladmin',
    env: 'MYSQL',
  },
  mariadb: {
    name: named('mariadb'),
    image: MARIADB,
    server: 'mariadbd',
    client: 'mariadb',
    admin: 'mariadb-admin',
    env: 'MARIADB',
  },
};
export type Family = keyof typeof FAMILY;
export async function mysqlServer(family: Family): Promise<number> {
  const { name, image, server, admin, env } = FAMILY[family];
  const pair = await ownCertificate();
  return shared({
    name,
    image,
    memory: '512m',
    options: [
      ...['--publish', '127.0.0.1::3306', '--env', `${env}_ROOT_PASSWORD=${PASSWORD}`],
      ...['--env', `${env}_INITDB_SKIP_TZINFO=1`, '--env', `CERT=${pair.cert}`, '--env', `KEY=${pair.private}`],
    ],
    command: `echo "$CERT" > /tmp/own.crt; echo "$KEY" > /tmp/own.key; chown mysql /tmp/own.*; chmod 600 /tmp/own.key
docker-entrypoint.sh ${server} ${SMALL} --ssl-cert=/tmp/own.crt --ssl-key=/tmp/own.key`,
    watch: 3306,
    port: 3306,
    // Over the network, because while it sets itself up it only listens inside
    ready: async (_, at) => (await docker('exec', at, admin, 'ping', '-h127.0.0.1', '-uroot', `-p${PASSWORD}`)).ok,
  });
}
/** Runs statements as whoever owns the server. */
export async function askMysql(family: Family, database: string, text: string): Promise<string> {
  const { name, client } = FAMILY[family];
  const signIn = ['--user=root', '--default-character-set=utf8mb4', '--skip-column-names', database];
  const { ok, said } = await dockerWith(text, 'exec', '-i', '-e', `MYSQL_PWD=${PASSWORD}`, name, client, ...signIn);
  if (!ok) throw new Error(said);
  return said;
}
/** The certificate that a server of ours is using. */
export const certificateOf = async (which: Family | 'sqlserver') =>
  (await docker('exec', which === 'sqlserver' ? SQL_NAME : FAMILY[which].name, 'cat', '/tmp/own.crt')).said;

const SQL_NAME = named('sqlserver');
/** It takes no password without several kinds of characters. */
export const SQL_PASSWORD = 'Made-up-42';
/**
 * SQL Server, in the edition that costs nothing for development and tests. Whoever starts it accepts Microsoft's licence
 * for that. It does not start with less than 2 GB, so only `pnpm check:sqlserver` uses it.
 */
export async function sqlServer(): Promise<number> {
  const pair = await ownCertificate('rsa');
  return shared({
    name: SQL_NAME,
    image: SQL_SERVER,
    memory: '2g',
    options: [
      ...['--publish', '127.0.0.1::1433', '--env', 'ACCEPT_EULA=Y', '--env', 'MSSQL_PID=Developer'],
      ...['--env', `MSSQL_SA_PASSWORD=${SQL_PASSWORD}`, '--env', 'MSSQL_MEMORY_LIMIT_MB=1300'],
      ...['--env', `CERT=${pair.cert}`, '--env', `KEY=${pair.private}`],
    ],
    command: `echo "$CERT" > /tmp/own.crt; echo "$KEY" > /tmp/own.key; chmod 600 /tmp/own.key
printf '[network]\ntlscert = /tmp/own.crt\ntlskey = /tmp/own.key\ntlsprotocols = 1.2\n' > /var/opt/mssql/mssql.conf
/opt/mssql/bin/sqlservr > /tmp/said`,
    watch: 1433,
    port: 1433,
    ready: async () => (await sqlcmd('master', 'select 1')).ok,
  });
}
const sqlcmd = (database: string, text: string) =>
  dockerWith(
    // Some statements have to be the first of theirs
    `set nocount on;\ngo\n${text}\ngo\n`,
    ...['exec', '-i', '-e', `SQLCMDPASSWORD=${SQL_PASSWORD}`, SQL_NAME, '/opt/mssql-tools18/bin/sqlcmd'],
    ...['-S', '127.0.0.1', '-U', 'sa', '-C', '-I', '-b', '-f', '65001', '-d', database],
  );
/** Runs statements as whoever owns the server. */
export async function askSqlServer(database: string, text: string): Promise<string> {
  const { ok, said } = await sqlcmd(database, text);
  if (!ok) throw new Error(said);
  return said;
}

const OBJECT_PORT = 8333;
export const postgresServer = () => postgresAt(DATABASE, POSTGRES, '320m', [5432, OBJECT_PORT]);
export const oldPostgresServer = () => postgresAt(named('postgres-13'), OLD_POSTGRES, '192m', [5432]);

/** A key it knows. Every other one is refused. */
export const OBJECT_KEY = { keyId: 'made-up', secret: 'made-up' };
/** Object storage. Whoever uses it uses the database too, so both share one network and go away together. */
export async function objectServer(): Promise<number> {
  await postgresServer();
  return shared({
    name: named('objects'),
    image: OBJECTS,
    memory: '224m',
    // It is busy with itself even when nobody asks it anything
    processor: '0.5',
    options: [
      '--network',
      `container:${DATABASE}`,
      '--env',
      'GOMAXPROCS=1',
      '--env',
      'GOMEMLIMIT=140MiB',
      ...['--env', `AWS_ACCESS_KEY_ID=${OBJECT_KEY.keyId}`, '--env', `AWS_SECRET_ACCESS_KEY=${OBJECT_KEY.secret}`],
    ],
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
