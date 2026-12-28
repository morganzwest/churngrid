/** A customer's side: a database of their own, and the way out to it through a real guard. */
import { randomBytes } from 'node:crypto';
import { type AddressInfo, connect as dial, isIP, Socket } from 'node:net';
import { makeGuard, type Passed } from '@churngrid/egress';
import { TokenChecker } from '@churngrid/tokens';
import postgres from 'postgres';
import { oldPostgresServer, postgresServer, THEIR_HOST } from './containers.ts';
import { makeDatabase } from './database.ts';

/** Somebody's own database, as a customer might have it: over TLS, with a certificate its owner made. */
export interface TheirDatabase {
  /** On this machine. The name in the certificate is `THEIR_HOST`, which only a test's guard can find. */
  port: number;
  database: string;
  user: string;
  password: string;
  certificate: string;
  /** Runs as the database's owner. */
  run<T>(work: (owner: postgres.Sql) => Promise<T>): Promise<T>;
  stop(): Promise<void>;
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
    port,
    database: name,
    user,
    password,
    certificate: row?.certificate ?? '',
    run: (work) => work(owner),
    stop: async () => {
      await owner.unsafe(`drop owned by ${user}; drop role ${user}`);
      await owner.end();
      await drop();
    },
  };
}

const PUBLIC = '93.184.216.34';
/** Stands in for the internet. Every name leads to a public address, and that to a port on this machine. */
export async function startGuard(publicKey: string) {
  const names: Record<string, string[]> = { [THEIR_HOST]: [PUBLIC] };
  const ports: Record<number, number> = {};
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
    dial: (_, port) => (ports[port] === 0 ? new Socket() : dial({ host: '127.0.0.1', port: ports[port] ?? 1 })),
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
export const fillTheirs = (db: TheirDatabase) => db.run((sql) => sql.unsafe(harbour(db.user)));
