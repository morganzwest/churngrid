/** Everything a source needs, and a customer's databases to make one from. */
import { newId } from '@churngrid/contract';
import { desc, eq, schema } from '@churngrid/db';
import {
  type AnyDatabase,
  fillTheirs,
  type StandInHubSpot,
  startPostgres,
  startTogether,
  stopIfFails,
  THEIR_HOST,
  type TheirBucket,
} from '@churngrid/testing';
import { expect } from 'vitest';
import type { SignIn } from '../src/index.ts';
import { everything, settled, start, type Workspace } from './start.ts';

type Which = NonNullable<Parameters<typeof startPostgres>[0]> | AnyDatabase;
/** One set-up for a file of tests. `who` gives whoever asks at the moment. */
export async function startTheirs(who: () => Workspace, which: Which[], bucket?: TheirBucket, there?: StandInHubSpot) {
  const [s, ...theirs] = await startTogether([
    start(bucket, there),
    ...which.map((w) => ('sql' in w ? w : startPostgres(w))),
  ]);
  await stopIfFails([s, ...theirs], () => Promise.all(theirs.map((db) => fillTheirs(db))));
  /** The port each has on the outside. */
  const at = new Map<AnyDatabase, number>(theirs.map((db) => [db, s.guard.open(db.port)]));
  const worker = s.work();

  const signIn = (db: AnyDatabase, more: Partial<SignIn> = {}): SignIn => ({
    kind: db.kind,
    host: THEIR_HOST,
    port: at.get(db) ?? 0,
    database: db.database,
    user: db.user,
    password: db.password,
    authority: db.certificate,
    ...more,
  });
  const connect = async (form: SignIn) => {
    const { id } = await s.connections.start(who(), form);
    const status = async () => (await s.connections.state(who(), id)).status;
    await expect.poll(status, { timeout: 60_000 }).not.toBe('testing');
    return s.connections.state(who(), id);
  };
  const add = async (db: AnyDatabase, only: string[], name = 'Operations') => {
    const state = await connect(signIn(db));
    const tables = everything(state).filter((t) => only.includes(t.name ?? ''));
    const { id } = await s.sources.add(who(), { connection: state.id, name, tables });
    return settled(s, who(), id);
  };
  const sync = async (id: string) => {
    await s.sources.sync(who(), id);
    const page = await settled(s, who(), id);
    const [job] = await s.t.db.withTenant(who(), (tx) =>
      tx.select().from(schema.jobs).orderBy(desc(schema.jobs.createdAt)).limit(1),
    );
    return { ...page, ...(job?.result as { asked: number; same: boolean }) };
  };
  const last = async (id: string) => {
    const [copy] = await s.t.db.withTenant(who(), (tx) =>
      tx
        .select()
        .from(schema.snapshots)
        .where(eq(schema.snapshots.sourceId, id))
        .orderBy(desc(schema.snapshots.number))
        .limit(1),
    );
    // In the order somebody chose them, which the copy itself does not keep
    const [first] = (await s.sources.one(who(), id)).tables;
    const kept = first && copy?.tables[first.id];
    if (!kept) throw new Error('There is no copy');
    return { table: first.id, ...kept };
  };
  /** What is in the first table of the last copy, whichever source it belongs to. */
  const contents = async (id: string) => (await last(id)).fingerprint;
  /** The same for a source made at this moment, with nothing to go on from. */
  const afresh = async (db: AnyDatabase, table: string) => contents((await add(db, [table], newId('source'))).id);
  const record = async (id: string, value: string) => {
    const { table, at: copy } = await last(id);
    const text = await s.store.readAll(who(), { kind: 'manifest', snapshot: copy, table });
    return s.copies.rows(who(), JSON.parse(text.toString()), value);
  };
  const stop = async () => {
    await worker.stop();
    await Promise.all([s, ...theirs].map((x) => x.stop()));
  };
  return { s, theirs, at, signIn, connect, add, sync, contents, afresh, record, stop };
}
