import { X509Certificate } from 'node:crypto';
import {
  APPROVED,
  type ApprovedKind,
  type ConnectProblem,
  type DatabasePass,
  Fault,
  type FileChoices,
  FileProfile,
  isApproved,
  isFetched,
  newId,
  type Refusal,
  type SignInKind,
} from '@churngrid/contract';
import { and, eq, gt, ne, schema, sql, type Tx } from '@churngrid/db';
import { isAddress, portOk } from '@churngrid/egress';
import { append } from '@churngrid/ledger';
import { enqueue, job } from '@churngrid/queue';
import { CannotOpen } from '@churngrid/vault';
import type { Parts, Workspace } from './parts.ts';
import { isRole } from './problems.ts';
import { CannotConnect } from './roles.ts';
import { addTry, countTest, forgetTries, tried } from './tries.ts';
import { gone, wrong } from './wrong.ts';

const { connections, sources } = schema;
export type Connection = typeof connections.$inferSelect;
const MOST_REFUSED = 5;
const WAIT = 15 * 60;
const LONGEST_LINK = 4000;
const HOUR = 3600;
/** The reader stops with a table from HubSpot after 25 minutes. */
const HALF_HOUR = 1800;

/**
 * What somebody filled in. The password is sealed at once, and never comes back (FR-34). For files the database is a
 * bucket, the user is the ID of a key or the name of a role, and no host means Amazon. For HubSpot nothing is filled in:
 * the database is the number of the account that the workspace is connected to, and the user its name.
 */
export interface SignIn {
  kind: SignInKind;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  authority: string;
  region?: string | undefined;
  folder?: string | undefined;
}
type Known = Omit<SignIn, 'password' | 'kind'>;
export interface ConnectionState {
  id: string;
  kind: Connection['kind'];
  /** What to call it, until it has a name. */
  name: string;
  status: Connection['status'];
  progress: number;
  problem: { field: string; refusal: Refusal } | null;
  found: FileProfile | null;
  /** What was corrected in the preview of a sheet or a link. */
  choices: FileChoices;
}

/** Sign-ins to somebody's own database, on their way to becoming a source. Each belongs to whoever made it. */
export class Connections {
  readonly #o: Pick<Parts, 'db' | 'store' | 'vault' | 'roles' | 'hubspot' | 'approvals'>;
  readonly #outgoing: string[];
  constructor(o: Pick<Parts, 'db' | 'store' | 'vault' | 'roles' | 'hubspot' | 'approvals'>, outgoing: string[] = []) {
    this.#o = o;
    this.#outgoing = outgoing;
  }

  /**
   * What the form shows: the addresses ChurnGrid connects from (FR-35), whom a role trusts, the HubSpot account, and what
   * a source uses now.
   */
  async about(tenant: Workspace, source?: string) {
    const trust = this.#o.roles ? { arn: this.#o.roles.arn, externalId: tenant.orgId } : null;
    const own = this.#o.hubspot;
    const hubspot = { app: own?.ready ?? false, connected: (await own?.account(tenant)) ?? null };
    const apps: ApprovedKind[] = this.#o.approvals?.kinds ?? [];
    const known = { addresses: this.#outgoing, trust, hubspot, apps, now: null as Known | null };
    if (source === undefined) return known;
    const [row] = await this.#in(tenant, (tx) =>
      tx
        .select()
        .from(connections)
        .where(
          eq(connections.id, sql`(select ${sources.connectionId} from ${sources} where ${sources.id} = ${source})`),
        ),
    );
    if (!row) throw gone();
    const { host, port, database, username: user, authority, region, folder } = row;
    const where = region === null || folder === null ? {} : { region, folder };
    // Whoever uses a key at Amazon gave its address, and the form asks for a key because of that
    const at = region !== null && isRole(user) ? '' : host;
    // Nobody signs in with what stands there for an approval. For a sheet that is open to anybody, it is as good as a link
    const name = isApproved(row.kind) ? '' : user;
    return { ...known, now: { host: at, port, database, user: name, authority: authority ?? '', ...where } };
  }

  /** Seals the password and asks for a first look, which signs in and lists the tables. */
  async start(tenant: Workspace, form: SignIn): Promise<{ id: string }> {
    const given =
      form.kind === 'hubspot'
        ? ofHubSpot(await this.#o.hubspot?.account(tenant))
        : form.kind === 's3'
          ? checkBucket(form, this.#o.roles !== undefined)
          : check(form);
    return this.#start(tenant, given);
  }

  /** The same for a link to a file, which is sealed like a password. Only its server is ever named again (FR-179). */
  async link(tenant: Workspace, form: { link: string }): Promise<{ id: string }> {
    const url = checkLink(form.link);
    const { hostname: host, port } = url;
    const at = { host, port: Number(port || 443), database: host.slice(0, 128), user: 'link' };
    return this.#start(tenant, { kind: 'link', ...at, password: url.href, authority: '' });
  }

  async #start(tenant: Workspace, given: Omit<SignIn, 'kind'> & { kind: Connection['kind'] }): Promise<{ id: string }> {
    const id = newId('connection');
    const { orgId, workspaceId } = tenant;
    await this.#in(tenant, async (tx) => {
      await mayTry(tx, given);
      await countTest(tx, orgId);
      const { kind, host, port, database, user, password, authority, region, folder } = given;
      const credential = password ? await this.#o.vault.seal(tx, tenant, 'source.credential', password) : null;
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
        region: region ?? null,
        folder: folder ?? null,
        authority: authority || null,
        credential,
        jobId,
      });
    });
    return { id };
  }

  /**
   * Fetches a sheet or a link again, and reads it with what somebody corrected in the preview (FR-180). If that does not
   * work, the preview is as it was, and `problem` says why.
   */
  async again(tenant: Workspace, id: string, choices: FileChoices): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const { kind, choices: before } = await myConnection(tx, tenant, id);
      if (!isFetched(kind)) throw gone();
      await countTest(tx, tenant.orgId);
      const [free] = await tx
        .update(connections)
        .set({ status: 'testing', problem: null, choices })
        .where(and(eq(connections.id, id), eq(connections.status, 'ready')))
        .returning({ id: connections.id });
      if (!free) throw new Fault('not-allowed', 'This is being read at the moment.');
      const jobId = await enqueue(tx, tenant, {
        kind: 'connect',
        refs: { connection: id, before: before as Record<string, string | number> },
      });
      await tx.update(connections).set({ jobId }).where(eq(connections.id, id));
    });
  }

  async state(tenant: Workspace, id: string): Promise<ConnectionState> {
    const { row, progress } = await this.#in(tenant, async (tx) => {
      const row = await myConnection(tx, tenant, id);
      return { row, progress: row.jobId ? ((await job(tx, row.jobId))?.progress ?? 0) : 0 };
    });
    const { kind, status, problem, choices } = row;
    const found = status === 'ready' ? await foundIn(this.#o, tenant, id) : null;
    const name = kind === 'hubspot' ? 'HubSpot' : row.database;
    return { id, kind, name, status, progress, problem, found, choices };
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
  o: Pick<Parts, 'db' | 'store' | 'vault' | 'approvals'>,
  tenant: Workspace,
  row: Connection,
): Promise<void> {
  const after = await o.db.withTenant(tenant, async (tx) => {
    const after = await forget(o, tx, tenant, row);
    if (isApproved(row.kind))
      await append(tx, tenant, {
        type: 'source.removed',
        text: `Approval of ${APPROVED[row.kind]} forgotten, because no source used it`,
        ref: row.id,
      });
    return after;
  });
  await after();
}
/** Gives back what is left to do once the transaction is over: whoever approved it hears that this has ended. */
export async function forget(
  o: Pick<Parts, 'store' | 'vault' | 'approvals'>,
  tx: Tx,
  tenant: Workspace,
  { id }: Pick<Connection, 'id'>,
): Promise<() => Promise<void>> {
  // Its keys may be renewed at this moment, and then others have to go than those that were there before
  const [row] = await tx.select().from(connections).where(eq(connections.id, id)).for('update');
  if (!row) return async () => {};
  const after = isApproved(row.kind) && o.approvals ? await o.approvals.leaving(tx, tenant, row) : async () => {};
  // The files first. If this stops half way, the row is still there to say what is left
  await o.store.removeLooks(tenant, row.id);
  await tx.delete(connections).where(eq(connections.id, row.id));
  if (row.credential) await o.vault.discard(tx, row.credential);
  return after;
}

/**
 * Before a workspace goes (FR-157): every way into somebody else's system is forgotten, and whoever approved one hears
 * that it has ended, as when a source is removed. Begun again, it goes on with those that are left.
 */
export async function forgetAll(
  o: Pick<Parts, 'db' | 'store' | 'vault' | 'approvals'>,
  tenant: Workspace,
): Promise<void> {
  const all = await o.db.withTenant(tenant, (tx) => tx.select({ id: connections.id }).from(connections));
  for (const row of all) {
    const leave = (parts: typeof o) =>
      o.db.withTenant(tenant, async (tx) => {
        await tx.update(sources).set({ connectionId: null }).where(eq(sources.connectionId, row.id));
        return forget(parts, tx, tenant, row);
      });
    const after = await leave(o).catch((error) => {
      // What nobody can open any more cannot be handed back either, and must not keep the rest from going
      if (!(error instanceof CannotOpen)) throw error;
      return leave({ ...o, approvals: undefined });
    });
    await after();
  }
}

/**
 * What a job needs to sign in. The token opens this one address, for as long as starting takes. For files and HubSpot it
 * is as long as the job, because they need more than one connection.
 */
export async function passFor(
  o: Parts,
  tenant: Workspace,
  row: Connection,
  jobId: string,
  first = false,
): Promise<DatabasePass> {
  const { kind, host, port, database, username: user, credential, authority, region, folder } = row;
  if (isApproved(kind) || kind === 'link') throw new Error('Nobody signs in to this');
  const files = region !== null && folder !== null;
  const behalf = { org: tenant.orgId, job: jobId };
  const [use, lasts] =
    kind === 'hubspot'
      ? (['web', HALF_HOUR] as const)
      : files
        ? (['storage', HOUR] as const)
        : (['database', 120] as const);
  const token = o.tokens.passage({ ...behalf, use, host, port }, lasts);
  const pass = { kind, host, port, database, user, authority, guard: o.guard, token };
  if (kind === 'hubspot') {
    const lent = (await o.hubspot?.lend(tenant, Number(database))) ?? { failed: 'not-connected' };
    if ('failed' in lent) throw new CannotConnect(lent.failed);
    return { ...pass, password: lent.access };
  }
  if (credential) {
    const password = await o.db.withTenant(tenant, (tx) => o.vault.open(tx, tenant, 'source.credential', credential));
    return { ...pass, password, ...(files ? { bucket: { region, folder, session: null } } : {}) };
  }
  if (!files || !o.roles) throw new Error('A sign-in without a secret');
  const asked = { role: user, region, bucket: database, folder };
  const { session, ...lent } = await o.roles.borrow(behalf, asked, tenant.orgId);
  if (first && (await o.roles.open(behalf, asked))) throw new CannotConnect('open-to-anyone');
  return { ...pass, ...lent, bucket: { region, folder, session } };
}

const account = (c: { kind: string; host: string; port: number }, user: string) => [
  'sign-in',
  c.kind,
  c.host,
  String(c.port),
  user,
];
/** After five refusals ChurnGrid leaves the account alone for a while, whoever asks (FR-33). */
async function mayTry(tx: Tx, c: Pick<Connection, 'kind' | 'host' | 'port'> & { user: string }): Promise<void> {
  const refused = await tried(tx, account(c, c.user));
  if (!refused || refused.count < MOST_REFUSED) return;
  const wait = Math.max(1, Math.ceil((refused.until.getTime() - Date.now()) / 1000));
  throw new Fault('too-many-requests', waiting(c, wait), { wait });
}
export async function leftAlone(tx: Tx, c: Connection): Promise<string | undefined> {
  const refused = await tried(tx, account(c, c.username));
  if (!refused || refused.count < MOST_REFUSED) return undefined;
  return waiting(c, Math.max(1, Math.ceil((refused.until.getTime() - Date.now()) / 1000)));
}
const waiting = (c: Pick<Connection, 'kind'>, seconds: number) => {
  const minutes = Math.ceil(seconds / 60);
  const whose = c.kind === 's3' ? 'service' : 'database';
  return `The ${whose} refused this sign-in five times. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, so that the account is not locked.`;
};
export async function countTry(tx: Tx, tenant: Workspace, c: Connection, failed?: ConnectProblem): Promise<void> {
  // A role, an approval or a link has no account that could be locked
  if (isRole(c.username) || isApproved(c.kind) || c.kind === 'link') return;
  const what = account(c, c.username);
  if (failed === 'sign-in-refused') await addTry(tx, tenant.orgId, what, WAIT, true);
  // Only a sign-in that worked says that the password is right
  else if (failed === undefined || failed === 'nothing-readable' || failed === 'hidden-rows')
    await forgetTries(tx, what);
}

function ofHubSpot(connected: { account: string; portal: number } | null | undefined): SignIn {
  if (!connected) throw new Fault('not-allowed', 'This workspace is not connected to HubSpot. Connect it first.');
  const { account, portal } = connected;
  const at = { host: 'api.hubapi.com', port: 443, database: String(portal), user: account.slice(0, 128) };
  return { kind: 'hubspot', ...at, password: '', authority: '' };
}

const amazon = (region: string) => `s3.${region}.amazonaws.com`;
const hostOf = (given: string) => {
  const host = given
    .trim()
    .replace(/^\[(.*)\]$/, '$1')
    .toLowerCase()
    .replace(/\.$/, '');
  if (!host) throw wrong('host', 'Enter a host name.');
  if (host.includes('\\'))
    throw wrong('host', 'Leave out the name of the instance, and enter the port that it listens on.');
  if (!isAddress(host) && /^tcp:|[,:]\d+$/.test(host))
    throw wrong('host', 'Enter only the name of the server. The port has a field of its own.');
  if (/[\s/@?#]|:\/\//.test(host)) throw wrong('host', 'Enter only the host name, without a web address or sign-in.');
  if (host.length > 253 || !(isAddress(host) || /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/.test(host)))
    throw wrong('host', 'This is not a host name.');
  return host;
};

/** Checks what can be known without asking anybody. Whether the address is safe is for the guard to say. */
function check(form: SignIn): SignIn {
  const host = hostOf(form.host);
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
  const { kind, port, password } = form;
  return { kind, host, port, database, user, password, authority: certificates(form.authority) };
}

/** The page of a Google sheet itself, and not one of the ways to get a file out of it. */
const SHEET_PAGE = /^\/spreadsheets\/(u\/\d+\/)?d\/(?!e\/)[^/]+(\/(edit|view|preview|htmlview)?)?$/;
function checkLink(given: string): URL {
  const link = given.trim();
  if (!link) throw wrong('link', 'Paste the link.');
  if (/^http:/i.test(link))
    throw wrong(
      'link',
      'This link starts with http, which is not encrypted. Try the same link with https:// at the start.',
    );
  const url = URL.canParse(link) ? new URL(link) : undefined;
  if (url?.protocol !== 'https:')
    throw wrong('link', 'This is not a whole link. Copy all of it, from https:// to the end.');
  if (link.length > LONGEST_LINK || url.hostname.length > 253) throw wrong('link', 'This link is too long.');
  if (url.username || url.password) throw wrong('link', 'Leave out the name and the password in front of the server.');
  if (!portOk('web', Number(url.port || 443)))
    throw wrong(
      'link',
      'ChurnGrid cannot use the number after the name of the server. Ask whoever gave you the link for one without it.',
    );
  if (url.hostname === 'docs.google.com' && SHEET_PAGE.test(url.pathname))
    throw wrong(
      'link',
      'This is the page on which people edit the sheet. Connect it as Google Sheets instead, or make a link with the steps below.',
    );
  if (url.hostname === 'docs.google.com' && /\/pub(html)?$/.test(url.pathname) && !url.searchParams.has('output'))
    throw wrong(
      'link',
      'This link shows the sheet as a web page. Publish it again, and choose “Comma-separated values (.csv)”.',
    );
  // It is for a browser, and no server ever hears it
  url.hash = '';
  return url;
}

/** The same for files. At Amazon a role is borrowed, if this installation can. Everywhere else there is a key. */
function checkBucket(form: SignIn, roles: boolean): SignIn {
  const database = form.database.trim();
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(database))
    throw wrong('database', 'Enter the name of the bucket alone, as in “exports”.');
  const inside = (form.folder ?? '').trim().replace(/^\/+|\/+$/g, '');
  const folder = inside && `${inside}/`;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: no folder has one
  if (folder.length > 500 || /[\x00-\x1f\x7f]/.test(folder)) throw wrong('folder', 'This is not a folder.');
  const region = (form.region ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(region)) throw wrong('region', 'Enter the region, such as eu-west-2.');
  if (/^\s*http:/i.test(form.host)) throw wrong('host', 'ChurnGrid only connects over https.');
  // Some services show the bucket at the end of their address
  const [place = '', ...path] = form.host
    .trim()
    .replace(/^https:\/\/|\/$/gi, '')
    .split('/');
  if (path.length && path.join('/') !== database)
    throw wrong('host', 'Leave out everything after the name of the server.');
  const [, name = place, own] = place.match(/^(.+):(\d{1,5})$/) ?? [];
  const at = place ? { host: hostOf(name), port: Number(own ?? 443) } : { host: amazon(region), port: 443 };
  if (!portOk('storage', at.port) || at.port > 65_535)
    throw wrong('host', 'This port belongs to another kind of service.');
  const given = { kind: form.kind, ...at, database, region, folder };
  const [user, password] = [form.user.trim(), form.password.trim()];
  if (roles && !place) {
    if (!/^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/.test(user))
      throw wrong('user', 'Enter the ARN of the role. It starts with arn:aws:iam::');
    return { ...given, user, password: '', authority: '' };
  }
  if (!/^[\x21-\x7e]{1,128}$/.test(user) || isRole(user)) throw wrong('user', 'Enter the ID of the key.');
  if (!/^[\x21-\x7e]{1,1000}$/.test(password)) throw wrong('password', 'Enter the secret of the key.');
  return { ...given, user, password, authority: certificates(form.authority) };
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
