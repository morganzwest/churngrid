import { X509Certificate } from 'node:crypto';
import {
  type ConnectProblem,
  type DatabaseKind,
  type DatabasePass,
  Fault,
  FileProfile,
  newId,
  type Refusal,
} from '@churngrid/contract';
import { and, eq, gt, ne, schema, sql, type Tx } from '@churngrid/db';
import { isAddress, portOk } from '@churngrid/egress';
import { enqueue, job } from '@churngrid/queue';
import type { Parts, Workspace } from './parts.ts';
import { addTry, forgetTries, tried } from './tries.ts';
import { gone, wrong } from './wrong.ts';

const { connections, sources } = schema;
export type Connection = typeof connections.$inferSelect;
/** For a whole organisation in an hour, so that nobody can look for servers with it. */
const MOST_TESTS = 30;
const MOST_REFUSED = 5;
const WAIT = 15 * 60;
const TESTS = ['tests'];

/** What somebody filled in. The password is sealed at once, and never comes back (FR-34). */
export interface SignIn {
  kind: DatabaseKind;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  authority: string;
}
type Known = Omit<SignIn, 'password'>;
export interface ConnectionState {
  id: string;
  kind: Connection['kind'];
  /** What to call it, until it has a name. */
  name: string;
  status: Connection['status'];
  progress: number;
  problem: { field: string; refusal: Refusal } | null;
  found: FileProfile | null;
}

/** Sign-ins to somebody's own database, on their way to becoming a source. Each belongs to whoever made it. */
export class Connections {
  readonly #o: Pick<Parts, 'db' | 'store' | 'vault'>;
  readonly #outgoing: string[];
  constructor(o: Pick<Parts, 'db' | 'store' | 'vault'>, outgoing: string[] = []) {
    this.#o = o;
    this.#outgoing = outgoing;
  }

  /** What the form shows: the addresses ChurnGrid connects from (FR-35), and what a source uses now. */
  async about(tenant: Workspace, source?: string): Promise<{ addresses: string[]; now: Known | null }> {
    if (source === undefined) return { addresses: this.#outgoing, now: null };
    const [row] = await this.#in(tenant, (tx) =>
      tx
        .select()
        .from(connections)
        .where(
          eq(connections.id, sql`(select ${sources.connectionId} from ${sources} where ${sources.id} = ${source})`),
        ),
    );
    if (!row) throw gone();
    const { kind, host, port, database, username, authority } = row;
    return {
      addresses: this.#outgoing,
      now: { kind, host, port, database, user: username, authority: authority ?? '' },
    };
  }

  /** Seals the password and asks for a first look, which signs in and lists the tables. */
  async start(tenant: Workspace, form: SignIn): Promise<{ id: string }> {
    const given = check(form);
    const id = newId('connection');
    const { orgId, workspaceId } = tenant;
    await this.#in(tenant, async (tx) => {
      await mayTry(tx, given);
      if ((await addTry(tx, orgId, TESTS, 3600)) > MOST_TESTS)
        throw new Fault(
          'too-many-requests',
          'Your organisation has tested many connections in the last hour. Try again in an hour.',
          { wait: 3600 },
        );
      const credential = await this.#o.vault.seal(tx, tenant, 'source.credential', given.password);
      const { kind, host, port, database, user, authority } = given;
      const jobId = await enqueue(tx, tenant, { kind: 'connect', refs: { connection: id } });
      await tx.insert(connections).values({
        id,
        orgId,
        workspaceId,
        person: tenant.actor.id,
        kind,
        host,
        port,
        database,
        username: user,
        authority: authority || null,
        credential,
        jobId,
      });
    });
    return { id };
  }

  async state(tenant: Workspace, id: string): Promise<ConnectionState> {
    const { row, progress } = await this.#in(tenant, async (tx) => {
      const row = await myConnection(tx, tenant, id);
      return { row, progress: row.jobId ? ((await job(tx, row.jobId))?.progress ?? 0) : 0 };
    });
    const { kind, status, problem } = row;
    const found = status === 'ready' ? await foundIn(this.#o, tenant, id) : null;
    return { id, kind, name: row.database, status, progress, problem, found };
  }

  async drop(tenant: Workspace, id: string): Promise<void> {
    const row = await this.#in(tenant, (tx) => myConnection(tx, tenant, id));
    await removeConnection(this.#o, tenant, row);
  }

  #in<T>(tenant: Workspace, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#o.db.withTenant(tenant, work);
  }
}

export async function myConnection(tx: Tx, tenant: Workspace, id: string): Promise<Connection> {
  const [row] = await tx
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.id, id),
        eq(connections.person, tenant.actor.id),
        ne(connections.status, 'used'),
        gt(connections.expiresAt, sql`now()`),
      ),
    );
  if (!row) throw gone();
  return row;
}

export async function foundIn(o: Pick<Parts, 'store'>, tenant: Workspace, id: string): Promise<FileProfile> {
  const bytes = await o.store.readAll(tenant, { kind: 'look', of: id, number: 1 });
  return FileProfile.parse(JSON.parse(bytes.toString('utf8')));
}

/** Everything about a sign-in nobody uses, its password included. */
export async function removeConnection(
  o: Pick<Parts, 'db' | 'store' | 'vault'>,
  tenant: Workspace,
  row: Pick<Connection, 'id' | 'credential'>,
): Promise<void> {
  await o.db.withTenant(tenant, (tx) => forget(o, tx, tenant, row));
}
export async function forget(
  o: Pick<Parts, 'store' | 'vault'>,
  tx: Tx,
  tenant: Workspace,
  row: Pick<Connection, 'id' | 'credential'>,
): Promise<void> {
  // The files first. If this stops half way, the row is still there to say what is left
  await o.store.removeLooks(tenant, row.id);
  await tx.delete(connections).where(eq(connections.id, row.id));
  await o.vault.discard(tx, row.credential);
}

/** What a job needs to sign in. The token opens this one address, for as long as starting takes. */
export async function passFor(o: Parts, tenant: Workspace, row: Connection, jobId: string): Promise<DatabasePass> {
  const { kind, host, port, database, username: user, authority } = row;
  const password = await o.db.withTenant(tenant, (tx) => o.vault.open(tx, tenant, 'source.credential', row.credential));
  const token = o.tokens.passage({ org: tenant.orgId, job: jobId, use: 'database', host, port }, 120);
  return { kind, host, port, database, user, password, authority, guard: o.guard, token };
}

const account = (c: { kind: string; host: string; port: number }, user: string) => [
  'sign-in',
  c.kind,
  c.host,
  String(c.port),
  user,
];
/** After five refusals ChurnGrid leaves the account alone for a while, whoever asks (FR-33). */
async function mayTry(tx: Tx, c: SignIn): Promise<void> {
  const refused = await tried(tx, account(c, c.user));
  if (!refused || refused.count < MOST_REFUSED) return;
  const wait = Math.max(1, Math.ceil((refused.until.getTime() - Date.now()) / 1000));
  throw new Fault('too-many-requests', waiting(wait), { wait });
}
export async function leftAlone(tx: Tx, c: Connection): Promise<string | undefined> {
  const refused = await tried(tx, account(c, c.username));
  if (!refused || refused.count < MOST_REFUSED) return undefined;
  return waiting(Math.max(1, Math.ceil((refused.until.getTime() - Date.now()) / 1000)));
}
const waiting = (seconds: number) => {
  const minutes = Math.ceil(seconds / 60);
  return `The database refused this sign-in five times. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, so that the account is not locked.`;
};
export async function countTry(tx: Tx, tenant: Workspace, c: Connection, failed?: ConnectProblem): Promise<void> {
  const what = account(c, c.username);
  if (failed === 'sign-in-refused') await addTry(tx, tenant.orgId, what, WAIT, true);
  // Only a sign-in that worked says that the password is right
  else if (failed === undefined || failed === 'nothing-readable') await forgetTries(tx, what);
}

/** Checks what can be known without asking anybody. Whether the address is safe is for the guard to say. */
function check(form: SignIn): SignIn {
  const plain = (value: string) => value.trim().replace(/^\[(.*)\]$/, '$1');
  const host = plain(form.host).toLowerCase().replace(/\.$/, '');
  if (!host) throw wrong('host', 'Enter a host name.');
  if (host.includes('\\'))
    throw wrong('host', 'Leave out the name of the instance, and enter the port that it listens on.');
  if (!isAddress(host) && /^tcp:|[,:]\d+$/.test(host))
    throw wrong('host', 'Enter only the name of the server. The port has a field of its own.');
  if (/[\s/@?#]|:\/\//.test(host)) throw wrong('host', 'Enter only the host name, without a web address or sign-in.');
  if (host.length > 253 || !(isAddress(host) || /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/.test(host)))
    throw wrong('host', 'This is not a host name.');
  if (!(form.port >= 1024 && form.port <= 65_535))
    throw wrong('port', 'Enter a port from 1024 to 65535. Lower ones belong to web, mail and sign-in services.');
  if (!portOk('database', form.port)) throw wrong('port', 'This port belongs to another kind of service.');
  const text = (field: 'database' | 'user', what: string) => {
    const value = form[field].trim();
    if (!value) throw wrong(field, `Enter the ${what}.`);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a zero ends a value when signing in
    if (value.length > 128 || /[\x00-\x1f\x7f]/.test(value)) throw wrong(field, `This is not a ${what}.`);
    return value;
  };
  const database = text('database', 'database name');
  const user = text('user', 'user name');
  if (!form.password) throw wrong('password', 'Enter the password.');
  if (form.password.length > 1000 || form.password.includes('\0')) throw wrong('password', 'This is not a password.');
  if (form.kind === 'sqlserver' && form.password.length > 128)
    throw wrong('password', 'This is not a password. SQL Server takes up to 128 characters.');
  return { ...form, host, database, user, authority: certificates(form.authority) };
}

function certificates(given: string): string {
  if (!given.trim()) return '';
  if (given.includes('PRIVATE KEY'))
    throw wrong('authority', 'This is a private key. Keep it to yourself, and add only the certificate.');
  const found = given.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ?? [];
  try {
    if (found.length === 0 || given.length > 20_000) throw new Error('None');
    return `${found.map((pem) => new X509Certificate(pem).toString().trim()).join('\n')}\n`;
  } catch {
    throw wrong('authority', 'This is not a certificate. It starts with -----BEGIN CERTIFICATE-----.');
  }
}
