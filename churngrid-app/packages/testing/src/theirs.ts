/** A customer's side: a database of their own, and the way out to it through a real guard. */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { type IncomingHttpHeaders, request } from 'node:http';
import { createServer } from 'node:https';
import { type AddressInfo, connect as dial, isIP, Socket } from 'node:net';
import { CreateBucketCommand, DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { DatabaseKind } from '@churngrid/contract';
import { makeGuard, type Passed } from '@churngrid/egress';
import { TokenChecker } from '@churngrid/tokens';
import postgres from 'postgres';
import {
  askMysql,
  askSqlServer,
  certificateOf,
  type Family,
  mysqlServer,
  OBJECT_KEY,
  objectServer,
  oldPostgresServer,
  ownCertificate,
  postgresServer,
  sqlServer,
  THEIR_HOST,
} from './containers.ts';
import { makeDatabase } from './database.ts';

/** Somebody's own database, as a customer might have it: over TLS, with a certificate its owner made. */
export interface AnyDatabase {
  kind: DatabaseKind;
  /** On this machine. The name in the certificate is `THEIR_HOST`, which only a test's guard can find. */
  port: number;
  database: string;
  user: string;
  password: string;
  certificate: string;
  /** Runs as the database's owner. */
  sql(text: string): Promise<unknown>;
  stop(): Promise<void>;
}
export interface TheirDatabase extends AnyDatabase {
  run<T>(work: (owner: postgres.Sql) => Promise<T>): Promise<T>;
}

/** On the shared server, or on one of an old version, which is started only when a test asks for it. */
export async function startPostgres(options: { version?: '13' | '18' } = {}): Promise<TheirDatabase> {
  const port = await (options.version === '13' ? oldPostgresServer() : postgresServer());
  const { admin, name, drop } = await makeDatabase(port, `harbour_${randomBytes(4).toString('hex')}`);
  const owner = postgres(admin, { max: 1, onnotice: () => {} });
  // A role of its own, because roles belong to the whole server
  const user = `reader_${name}`;
  const password = randomBytes(18).toString('base64url');
  await owner.unsafe(`create role ${user} login password '${password}'`);
  const [row] = await owner<{ certificate: string }[]>`select pg_read_file('/tmp/own.crt') as certificate`;
  return {
    kind: 'postgres',
    port,
    database: name,
    user,
    password,
    certificate: row?.certificate ?? '',
    run: (work) => work(owner),
    sql: (text) => owner.unsafe(text),
    stop: async () => {
      await owner.unsafe(`drop owned by ${user}; drop role ${user}`);
      await owner.end();
      await drop();
    },
  };
}

export async function startMysql(family: Family = 'mysql'): Promise<AnyDatabase> {
  const port = await mysqlServer(family);
  // The server goes away when nobody is connected, and these tests come and go. This one only holds the line
  const held = dial({ host: '127.0.0.1', port }).on('error', () => {});
  const database = `harbour_${randomBytes(4).toString('hex')}`;
  const user = `reader_${database}`;
  const password = randomBytes(18).toString('base64url');
  await askMysql(family, 'mysql', `create database ${database}; create user ${user} identified by '${password}'`);
  return {
    kind: 'mysql',
    port,
    database,
    user,
    password,
    certificate: await certificateOf(family),
    sql: (text) => askMysql(family, database, text),
    stop: async () => {
      await askMysql(family, 'mysql', `drop database ${database}; drop user ${user}`);
      held.destroy();
    },
  };
}

export async function startSqlServer(): Promise<AnyDatabase> {
  const port = await sqlServer();
  const held = dial({ host: '127.0.0.1', port }).on('error', () => {});
  const database = `harbour_${randomBytes(4).toString('hex')}`;
  const user = `reader_${database}`;
  const password = `Aa1-${randomBytes(18).toString('base64url')}`;
  await askSqlServer('master', `create database ${database}; alter database ${database} set recovery simple`);
  await askSqlServer(database, `create login ${user} with password = '${password}'; create user ${user}`);
  return {
    kind: 'sqlserver',
    port,
    database,
    user,
    password,
    certificate: await certificateOf('sqlserver'),
    sql: (text) => askSqlServer(database, text),
    stop: async () => {
      const alone = `alter database ${database} set single_user with rollback immediate`;
      await askSqlServer('master', `${alone}; drop database ${database}; drop login ${user}`);
      held.destroy();
    },
  };
}

/** Where Amazon keeps files in London. Only a test's guard leads somewhere else. */
export const AMAZON = 's3.eu-west-2.amazonaws.com';
/** A role that asks for an external ID, as it should, and one that lets anybody in. */
export const ROLES = {
  good: 'arn:aws:iam::000000000000:role/churngrid-read',
  open: 'arn:aws:iam::000000000000:role/open-to-anyone',
};
/** The server here knows no session that Amazon lent, so a request that shows one is signed again without it. */
function unlent({ 'x-amz-security-token': token, ...headers }: IncomingHttpHeaders, path = '/'): IncomingHttpHeaders {
  if (!token) return headers;
  const [, scope = '', signed = ''] =
    headers.authorization?.match(/Credential=[^/]+\/([^,]+),SignedHeaders=([^,]+)/) ?? [];
  const names = signed.split(';').filter((name) => name !== 'x-amz-security-token');
  if (token !== 'made-up' || names.length === signed.split(';').length) return {};
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const [at, query = ''] = path.split('?');
  const lines = names.map((name) => `${name}:${headers[name]}`);
  const asked = ['GET', at, query, ...lines, '', names.join(';'), headers['x-amz-content-sha256']].join('\n');
  const text = ['AWS4-HMAC-SHA256', headers['x-amz-date'], scope, hash(asked)].join('\n');
  const key = scope
    .split('/')
    .reduce<string | Buffer>((k, part) => createHmac('sha256', k).update(part).digest(), `AWS4${OBJECT_KEY.secret}`);
  const signature = createHmac('sha256', key).update(text).digest('hex');
  const by = `Credential=${OBJECT_KEY.keyId}/${scope},SignedHeaders=${names.join(';')},Signature=${signature}`;
  return { ...headers, authorization: `AWS4-HMAC-SHA256 ${by}` };
}
/**
 * Somebody's own bucket: a real server for files, behind TLS with a certificate for `THEIR_HOST` and for Amazon.
 * `trusts` says which external ID the good role takes.
 */
export async function startBucket(trusts: (id: string) => Promise<boolean> | boolean) {
  const objects = await objectServer();
  const { cert, private: key } = await ownCertificate('ec', [THEIR_HOST, AMAZON]);
  const server = createServer({ cert, key }, ({ method, url: path, headers }, answer) => {
    const about = { host: '127.0.0.1', port: objects, method, path, headers: unlent(headers, path) };
    const asked = request(about, (said) => {
      answer.writeHead(said.statusCode ?? 502, said.headers);
      said.pipe(answer);
    });
    asked.on('error', () => answer.destroy()).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const s3 = new S3Client({
    endpoint: `http://127.0.0.1:${objects}`,
    region: 'eu-west-2',
    credentials: { accessKeyId: OBJECT_KEY.keyId, secretAccessKey: OBJECT_KEY.secret },
    forcePathStyle: true,
  });
  const Bucket = `fernhill-${randomBytes(4).toString('hex')}`;
  await s3.send(new CreateBucketCommand({ Bucket }));
  return {
    ...OBJECT_KEY,
    port: (server.address() as AddressInfo).port,
    bucket: Bucket,
    certificate: cert,
    put: (Key: string, Body: string | Uint8Array) => s3.send(new PutObjectCommand({ Bucket, Key, Body })),
    remove: (Key: string) => s3.send(new DeleteObjectCommand({ Bucket, Key })),
    /** Stands in for the part of Amazon that lends roles. */
    lend: async (_: unknown, asked: { url: string; body?: string | Uint8Array }) => {
      const form = new URLSearchParams(String(asked.body));
      const role = form.get('RoleArn');
      const may = role === ROLES.open || (role === ROLES.good && (await trusts(form.get('ExternalId') ?? '')));
      const { keyId, secret } = OBJECT_KEY;
      const said = (status: number, body: string) => ({ status, headers: {}, body, bytes: Buffer.from(body) });
      return may && asked.url === 'https://sts.eu-west-2.amazonaws.com/'
        ? said(
            200,
            `<Credentials><AccessKeyId>${keyId}</AccessKeyId><SecretAccessKey>${secret}</SecretAccessKey><SessionToken>made-up</SessionToken></Credentials>`,
          )
        : said(403, '<Error><Code>AccessDenied</Code></Error>');
    },
    stop: async () => {
      s3.destroy();
      await new Promise((done) => server.close(done));
    },
  };
}
export type TheirBucket = Awaited<ReturnType<typeof startBucket>>;

const PUBLIC = '93.184.216.34';
/** Stands in for the internet. Every name leads to a public address, and its ports to some on this machine. */
export async function startGuard(publicKey: string) {
  const names: Record<string, string[]> = { [THEIR_HOST]: [PUBLIC], [AMAZON]: [PUBLIC] };
  const ports: Record<string, number> = {};
  const portOf = (address: string, port: number) => ports[`${address} ${port}`] ?? ports[port];
  const log: Passed[] = [];
  const server = makeGuard({
    checker: new TokenChecker(publicKey),
    wait: 2000,
    log: (entry) => log.push(entry),
    lookup: async (host) => {
      const found = isIP(host) ? [host] : names[host];
      if (!found) throw new Error('ENOTFOUND');
      return found;
    },
    dial: (address, port) =>
      portOf(address, port) === 0 ? new Socket() : dial({ host: '127.0.0.1', port: portOf(address, port) ?? 1 }),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  let next = 5432;
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    names,
    log,
    /** Gives a server on this machine a port on the outside. 0 stands for one that says nothing, not even no. */
    open: (local: number, port = next++) => {
      ports[port] = local;
      return port;
    },
    /** Puts a stand-in for a service on the internet, at its own name and at an address of its own. */
    serve: ({ host, port }: { host: string; port: number }) => {
      const address = `93.184.216.${100 + Object.keys(names).length}`;
      names[host] = [address];
      ports[`${address} 443`] = port;
    },
    stop: () => new Promise<void>((done) => server.close(() => done())),
  };
}
export type TestGuard = Awaited<ReturnType<typeof startGuard>>;

/** Made-up clients and invoices, with the names and types that people really use. */
const harbour = (user: string) => `
create table clients (id integer primary key, "Company Name" text not null, contact_email text, plan varchar(20),
  monthly_fee numeric(10,2), seats smallint, is_active boolean, signed_on date, updated_at timestamptz not null default now());
insert into clients select i, 'Client ' || i, 'person' || i || '@client' || i || '.example',
  (array['Basic','Standard','Premium'])[1 + i % 3], 100 + i, i % 40, i % 5 <> 0, date '2021-01-01' + i, now() - interval '3 days'
  from generate_series(1, 5000) i;
create table invoices (invoice_no uuid primary key default gen_random_uuid(), client_id integer not null references clients,
  issued date not null, amount money, paid_late boolean);
insert into invoices (client_id, issued, amount, paid_late)
  select 1 + i % 5000, date '2024-01-01' + i % 700, (i % 900)::numeric::money, i % 7 = 0 from generate_series(1, 30000) i;
analyze;
grant select on clients, invoices to ${user};`;
/** The same in the words of MySQL. It has no question that makes rows out of nothing, so the numbers come from here. */
const harbourInMysql = (user: string) => `
create table clients (id int primary key, \`Company Name\` varchar(200) not null, contact_email text, plan varchar(20),
  monthly_fee decimal(10,2), seats smallint, is_active boolean, signed_on date,
  updated_at timestamp not null default current_timestamp);
create table invoices (invoice_no char(36) primary key, client_id int not null, issued date not null,
  amount decimal(12,2), paid_late bit(1), foreign key (client_id) references clients (id));
create table counted (i int primary key);
insert into counted values ${Array.from({ length: 30_000 }, (_, i) => `(${i + 1})`).join()};
insert into clients select i, concat('Client ', i), concat('person', i, '@client', i, '.example'),
  elt(1 + i % 3, 'Basic', 'Standard', 'Premium'), 100 + i, i % 40, i % 5 <> 0, '2021-01-01' + interval i day,
  now() - interval 3 day from counted where i <= 5000;
insert into invoices select uuid(), 1 + i % 5000, '2024-01-01' + interval i % 700 day, i % 900, i % 7 = 0 from counted;
analyze table clients, invoices;
grant select on clients to ${user}; grant select on invoices to ${user};`;
/** And in those of SQL Server. */
const harbourInSqlServer = (user: string) => `
create table clients (id int primary key, [Company Name] nvarchar(200) not null, contact_email nvarchar(max), [plan] varchar(20),
  monthly_fee decimal(10,2), seats smallint, is_active bit, signed_on date, updated_at datetime2 not null default sysutcdatetime());
create table invoices (invoice_no uniqueidentifier primary key default newid(), client_id int not null references clients,
  issued date not null, amount money, paid_late bit);
create table counted (i int primary key);
insert into counted select value from generate_series(1, 30000);
insert into clients select i, concat('Client ', i), concat('person', i, '@client', i, '.example'),
  choose(1 + i % 3, 'Basic', 'Standard', 'Premium'), 100 + i, i % 40, iif(i % 5 <> 0, 1, 0), dateadd(day, i, '2021-01-01'),
  dateadd(day, -3, sysutcdatetime()) from counted where i <= 5000;
insert into invoices (client_id, issued, amount, paid_late)
  select 1 + i % 5000, dateadd(day, i % 700, '2024-01-01'), i % 900, iif(i % 7 = 0, 1, 0) from counted;
grant select on clients to ${user}; grant select on invoices to ${user};`;
const HARBOURS = { postgres: harbour, mysql: harbourInMysql, sqlserver: harbourInSqlServer };
export const fillTheirs = (db: AnyDatabase) => db.sql(HARBOURS[db.kind](db.user));
