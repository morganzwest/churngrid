/** Everything a source needs, as in an installation: the database, storage, the reader and the worker. */
import { randomBytes } from 'node:crypto';
import { Fault, type FileProfile, newId } from '@churngrid/contract';
import { type Db, schema, type Tenant } from '@churngrid/db';
import { Inside } from '@churngrid/egress';
import { read } from '@churngrid/ledger';
import { type Handler, Worker, type WorkerLog } from '@churngrid/queue';
import { connectStorage, prepareBuckets, Store } from '@churngrid/storage';
import {
  type StandInHubSpot,
  startDatabase,
  startGuard,
  startObjects,
  startReader,
  startTogether,
  stopIfFails,
  type TheirBucket,
} from '@churngrid/testing';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { LocalKey, Vault } from '@churngrid/vault';
import { expect } from 'vitest';
import {
  type Chosen,
  Connections,
  Copies,
  type Decision,
  handlers,
  type Parts,
  Roles,
  Sources,
  Uploads,
} from '../src/index.ts';

export type Workspace = Required<Tenant>;
/** With `bucket`, roles at Amazon are borrowed too, and lead there. `there` stands in for HubSpot. */
export async function start(bucket?: TheirBucket, there?: StandInHubSpot) {
  const keys = makeTokenKeys();
  const [t, objects, reader, guard] = await startTogether([
    startDatabase(),
    startObjects(),
    startReader(keys.publicKey, bucket?.certificate ?? there?.ca),
    startGuard(keys.publicKey),
  ]);
  const s3 = connectStorage(objects.connection);
  await stopIfFails([t, reader, guard], () => prepareBuckets(s3, objects.buckets));
  const vault = new Vault(new LocalKey(randomBytes(32)));
  const store = new Store({ s3, bucket: objects.buckets.files, vault, db: t.db });
  const parts: Parts = {
    db: t.db,
    store,
    reader: new Inside(reader.address),
    tokens: new TokenMaker(keys.privateKey),
    vault,
    guard: guard.address,
    ...(bucket && {
      roles: new Roles({
        arn: 'arn:aws:iam::111111111111:user/churngrid',
        credentials: { accessKeyId: 'made-up', secretAccessKey: 'made-up' },
        outside: { send: bucket.lend },
      }),
    }),
  };
  if (bucket) guard.open(bucket.port, 443);
  if (there) guard.serve(there);
  const log: WorkerLog[] = [];
  /** A package that adds work of its own gives all of it. */
  const work = (all: Record<string, Handler> = handlers(parts, async () => {})) =>
    new Worker({ db: t.db, handlers: all, pollMs: 50, againMs: 100, log: (e) => log.push(e) }).start();
  const copies = new Copies(store);
  return {
    t,
    s3,
    bucket: objects.buckets.files,
    store,
    parts,
    publicKey: keys.publicKey,
    log,
    work,
    copies,
    reader,
    guard,
    connections: new Connections(parts),
    uploads: new Uploads(parts),
    sources: new Sources(parts, copies),
    stop: () => Promise.all([t.stop(), reader.stop(), guard.stop()]),
  };
}
export type Started = Awaited<ReturnType<typeof start>>;

/** A made-up organisation with one workspace, and a person of its own. */
export async function somebody(db: Db): Promise<Workspace> {
  const tenant = {
    orgId: newId('organisation'),
    workspaceId: newId('workspace'),
    actor: { kind: 'person', id: newId('user'), route: 'Console', address: null },
  } as const;
  const { orgId, workspaceId } = tenant;
  await db.withTenant({ orgId, actor: tenant.actor }, async (tx) => {
    await tx.insert(schema.organisations).values({ id: orgId, name: 'Harbour IT Support' });
    await tx.insert(schema.workspaces).values({ id: workspaceId, orgId, name: 'UK clients' });
  });
  return tenant;
}

export const send = async (s: Started, who: Workspace, name: string, bytes: Buffer, modified = 1) => {
  const { id, piece, have } = await s.uploads.start(who, { name, size: bytes.length, modified });
  for (let n = 0; n * piece < bytes.length; n++)
    if (!have.includes(n)) await s.uploads.piece(who, id, n, bytes.subarray(n * piece, (n + 1) * piece));
  await s.uploads.finish(who, id);
  return id;
};
export const looked = async (s: Started, who: Workspace, id: string) => {
  await expect.poll(async () => (await s.uploads.state(who, id)).status, { timeout: 60_000 }).not.toBe('looking');
  return s.uploads.state(who, id);
};
/** Every table, with the columns as the preview suggests them. Rows that may be hidden are agreed to. */
export const everything = (state: { found: FileProfile | null }): Chosen[] =>
  (state.found?.tables ?? []).map((t) => ({
    name: t.name,
    columns: t.columns.map(({ name, type, writing, flag }) => ({ name, type, writing, keep: !flag })),
    ...(t.sight === 'part' ? { partly: true } : {}),
  }));
export const settled = async (s: Started, who: Workspace, id: string) => {
  await expect.poll(async () => (await s.sources.one(who, id)).status, { timeout: 60_000 }).not.toBe('syncing');
  return s.sources.one(who, id);
};
/** The answer that everything is as it was suggested, unless `more` says otherwise. */
export const answer = (page: Awaited<ReturnType<typeof settled>>, more: Partial<Decision> = {}) => ({
  id: page.id,
  change: page.change?.id ?? '',
  tables: (page.change?.tables ?? []).map((t) => ({
    id: t.id,
    missing: t.missing.map((m) => ({ name: m.name, now: m.match?.name ?? null })),
    retyped: t.retyped.map(({ name }) => ({ name, read: 'as-now' as const })),
    add: [],
    ...more,
  })),
});
export const trail = async (s: Started, who: Workspace) =>
  (await s.t.db.withTenant(who, (tx) => read(tx, {}, 50))).map((e) => e.text);

/** What a person is told when it is refused, or nothing when it is not. */
export const fault = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (e: Fault) => (e instanceof Fault ? (e.errors[0]?.message ?? e.message) : String(e)),
  );
