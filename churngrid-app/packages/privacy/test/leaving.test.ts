/**
 * Deleting one of two workspaces, and one of two organisations (FR-157). Every table has rows of what goes and of what
 * stays, and there are real files. What stays has a version that is live, and has to score, open and sign in afterwards.
 */
import { randomBytes } from 'node:crypto';
import { ListMultipartUploadsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { Auth, type Place } from '@churngrid/auth';
import { codeAt, stepAt } from '@churngrid/auth/totp';
import { newId } from '@churngrid/contract';
import { connect, type Db, schema, sql } from '@churngrid/db';
import { QUICK } from '@churngrid/testing';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { NOTHING_OUTSIDE } from '../../auth/test/start.ts';
import { scoreDue } from '../../scores/src/index.ts';
import { startScores } from '../../scores/test/start.ts';
import type { Workspace } from '../../sources/test/start.ts';
import { Leaving } from '../src/index.ts';
import { fillEveryTable, tablesOf, whereIs, workspaceIn } from './fill.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const PASSWORD = 'otter candle bridge 42';
const FROM = { address: '198.51.100.1', agent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0' };
/** People and the installation belong to no organisation. Whoever adds a table without one has to say so here. */
const OF_NO_ORGANISATION = [
  'challenges',
  'migrations',
  'notes_kept',
  'organisations',
  'passkeys',
  'programs',
  'recovery_codes',
  'schedules',
  'sessions',
  'sign_ups',
  'tries',
  'trusted_devices',
  'users',
];
/** What gives work in every workspace and does not ask whether one is closed, with the reason. */
const ALSO_WHILE_CLOSED = {
  api_key_of: 'only says whose a key is. Keys.enter refuses it',
  approvals_due: 'keeps approvals alive, so that they can be handed back',
  batches_over: 'only tidies up',
  deletions_over: 'is the removal itself',
  hubspot_due: 'keeps the approval alive, so that it can be handed back',
  hubspot_holder: 'only says whose an account is. Evaluations answer as if it was nobody’s',
  sources_to_tidy: 'only tidies up',
  webhooks_not_sealed: 'only seals secrets from before',
};

let a: Awaited<ReturnType<typeof startScores>>;
let auth: Auth;
let keeper: Db;
let harbour: Awaited<ReturnType<typeof person>>;
let tidewell: Awaited<ReturnType<typeof person>>;
let uk: Workspace;
let ireland: Workspace;
let payroll: Workspace;
let pensions: Workspace;
/** How far the clock of the people is ahead of the real one, so that each code can be used once. */
let ahead = 0;
/** The clock of the worker that nobody can set. */
let passed = 0;
const log: object[] = [];
const disconnected: { workspace: string; rows: number }[] = [];

async function person(organisation: string) {
  const email = `${organisation.split(' ')[0]?.toLowerCase()}@harbour.example`;
  await auth.signUp({ organisation, name: 'Marta Ellis', email, password: PASSWORD }, FROM);
  let text = '';
  await auth.sendWaiting(async (mail) => {
    if (mail.to === email) text = mail.text;
  });
  await auth.confirm(text.match(/#(\S+)/)?.[1] ?? '', FROM);
  const { session } = await auth.signIn({ email, password: PASSWORD }, FROM);
  const { key } = await auth.second.begin(session, FROM);
  const done = await auth.second.confirm(session, code(key), FROM);
  const [org] = await auth.organisations.list(done.session, FROM);
  const place = await auth.organisations.enter(done.session, org?.id ?? '', FROM);
  if (!place) throw new Error('Nobody can enter');
  return { email, key, place, id: done.session.user.id, orgId: place.tenant.orgId };
}
const code = (key: string) => codeAt(key, stepAt(new Date(Date.now() + ahead)));
/** Somebody who has just given a code, however long the tests have taken until here. */
const proved = (place: Place): Place => ({
  ...place,
  session: { ...place.session, provedAt: new Date(Date.now() + ahead) },
});
const opened = async (place: Place, workspaceId: string) => {
  const inside = await auth.organisations.open(place, workspaceId);
  if (!inside) throw new Error('No such workspace');
  return proved(inside);
};
const makeWorker = () =>
  new Leaving({
    ...a.s.parts,
    keeper,
    people: auth.closing,
    notes: { write: async () => {} },
    hubspot: {
      disconnect: async ({ workspaceId }) =>
        void disconnected.push({ workspace: workspaceId, rows: (await rowsWith([workspaceId])).length }),
    },
    log: (entry) => log.push(entry),
    passed: () => passed,
  });
const rowsWith = (ids: string[]) => a.s.t.asAdmin((admin) => whereIs(admin, ids));
/** Time goes by for the database. The days that the worker has counted stay as they are. */
const later = (ms: number) =>
  a.s.t.asAdmin(
    (admin) => admin`update churngrid.deletions set
      asked_at = asked_at - ${ms} * interval '1 millisecond', due_at = due_at - ${ms} * interval '1 millisecond',
      looked_at = looked_at - ${ms} * interval '1 millisecond' where removing_since is null`,
  );
const waiting = () =>
  a.s.t.asAdmin(
    (admin) => admin<{ waited: number; due: boolean; removing: boolean }[]>`
      select waited::float8 as waited, due_at <= now() as due, removing_since is not null as removing
        from churngrid.deletions`,
  );
/** Thirty days and a bit in which the worker ran all the time. */
async function thirtyDays(worker: Leaving) {
  await worker.count();
  await later(30 * DAY + MINUTE);
  passed += 30 * DAY + MINUTE;
  await worker.count();
}
/** Every file, and every one that somebody began and never finished. */
async function files(prefix = 'org/'): Promise<string[]> {
  const where = { Bucket: a.s.bucket, Prefix: prefix };
  const found: string[] = [];
  for (let StartAfter: string | undefined; ; ) {
    const { Contents = [] } = await a.s.s3.send(
      new ListObjectsV2Command({ ...where, ...(StartAfter ? { StartAfter } : {}) }),
    );
    found.push(...Contents.flatMap((o) => o.Key ?? []));
    StartAfter = Contents.at(-1)?.Key;
    if (!StartAfter) break;
  }
  const { Uploads = [] } = await a.s.s3.send(new ListMultipartUploadsCommand(where));
  return [...found, ...Uploads.map((u) => `${u.Key} not finished`)].sort();
}
const folder = ({ orgId, workspaceId }: Workspace) => `org/${orgId}/ws/${workspaceId}/`;
/** Each row of each table, as text. */
const everyRow = () =>
  a.s.t.asAdmin(async (admin) => {
    const all: string[] = [];
    for (const table of (await tablesOf(admin)).keys())
      for (const { row } of await admin.unsafe<{ row: string }[]>(`select t::text as row from churngrid."${table}" t`))
        all.push(`${table} ${row}`);
    return all;
  });
/** What is gone now and was about nothing that had to go. */
const wronglyGone = async (before: string[], ids: string[]) => {
  const now = new Set(await everyRow());
  return before.filter((row) => !now.has(row) && !ids.some((id) => row.includes(id)));
};
/** Nobody is at work any more, so that whatever changes from here on is because of a test. */
const settled = () =>
  expect
    .poll(
      () => a.s.t.asAdmin((admin) => admin`select kind from churngrid.jobs where status in ('waiting', 'running')`),
      { timeout: 60_000 },
    )
    .toHaveLength(0);
/** Harbour signs in and opens Ireland, where everybody is scored again. */
async function stillWorks() {
  ahead += 2 * MINUTE;
  const { session } = await auth.signIn({ email: harbour.email, password: PASSWORD }, FROM);
  const given = { kind: 'code', code: code(harbour.key), trust: false } as const;
  const done = await auth.second.finish(session, given, FROM);
  expect(done.session.strength).toBe('full');
  const place = await auth.organisations.enter(done.session, harbour.orgId, FROM);
  expect(place && (await auth.organisations.open(place, ireland.workspaceId))).toBeDefined();
  const before = (await a.scores.overview(ireland)).run?.id;
  expect(before).toBeDefined();
  await a.s.t.asAdmin((admin) => admin`update churngrid.jobs set created_at = created_at - interval '1 day'`);
  await scoreDue(a.s.t.db, new Date(`${new Date().toISOString().slice(0, 10)}T09:00:00Z`));
  const { run } = await a.scored(ireland);
  expect(run?.id).not.toBe(before);
  expect(run?.records).toBeGreaterThan(0);
  await settled();
  expect(await auth.trail.check(harbour.place)).toMatchObject({ ok: true });
}

beforeAll(async () => {
  a = await startScores();
  const { db, vault } = a.s.parts;
  keeper = connect(a.s.t.urls.privacy, { max: 4 });
  auth = new Auth({
    ...{ db, vault, outside: NOTHING_OUTSIDE, address: 'https://churngrid.example' },
    ...{ breached: async () => false, now: () => new Date(Date.now() + ahead), evenMs: 0, passwordCost: QUICK },
  });
  harbour = await person('Harbour IT Support');
  tidewell = await person('Tidewell Payroll');
  const made = async (place: Place, name: string): Promise<Workspace> => {
    const { id } = await auth.organisations.addWorkspace(place, { name, about: '' });
    return { ...place.tenant, workspaceId: id };
  };
  uk = await made(harbour.place, 'UK clients');
  [payroll, pensions] = [await made(tidewell.place, 'Payroll'), await made(tidewell.place, 'Pensions')];
  // This one begins without a question, because `live` makes one
  ireland = { ...harbour.place.tenant, workspaceId: newId('workspace') };
  const { orgId, workspaceId } = ireland;
  await db.withTenant(harbour.place.tenant, (tx) =>
    tx.insert(schema.workspaces).values({ id: workspaceId, orgId, name: 'Ireland' }),
  );
});
afterAll(async () => {
  await keeper?.close();
  await a?.stop();
});

it('begins with a version that is live, and a row in every table that belongs to somebody', async () => {
  await a.live(ireland);
  await settled();

  for (const who of [uk, payroll, pensions]) {
    for (let n = 0; n < 3; n++)
      await a.s.store.write(who, { kind: 'dataset', dataset: newId('dataset') }, Buffer.from('made up'));
    const begun = await a.s.store.begin(who, { kind: 'upload', upload: newId('upload') });
    await a.s.store.add(who, begun, { number: 0, from: 0, bytes: randomBytes(100), last: true });
  }
  await a.s.t.asAdmin(async (admin) => {
    await fillEveryTable(admin, [
      { orgId: harbour.orgId, workspaceIds: [uk.workspaceId] },
      { orgId: tidewell.orgId, workspaceIds: [payroll.workspaceId, pensions.workspaceId] },
    ]);
    // A made-up beginning would not fit this trail, which is checked below
    await admin`delete from churngrid.ledger_starts where chain = ${harbour.orgId}`;
  });

  const tables = await a.s.t.asAdmin(tablesOf);
  await auth.closing.ask(await opened(harbour.place, uk.workspaceId), { name: 'UK clients' });
  await auth.closing.ask(proved(tidewell.place), { name: 'Tidewell Payroll' });
  const [ofUk, ofTidewell] = [
    new Set((await rowsWith([uk.workspaceId])).map((r) => r.table)),
    new Set((await rowsWith([tidewell.orgId])).map((r) => r.table)),
  ];
  const empty: string[] = [];
  const loose: string[] = [];
  for (const [table, columns] of tables) {
    if (workspaceIn(columns) && !ofUk.has(table)) empty.push(`${table} of a workspace`);
    if (!columns.some((c) => c.name === 'org_id')) loose.push(table);
    else if (!ofTidewell.has(table)) empty.push(`${table} of an organisation`);
  }
  // Otherwise nothing below would show that its rows go
  expect(empty).toEqual([]);
  expect(loose.sort()).toEqual(OF_NO_ORGANISATION);
  await auth.closing.cancel(tidewell.place);
  await auth.closing.cancel(await opened(harbour.place, uk.workspaceId));
});

it('gives no work in a workspace that is closed', async () => {
  // Each asks by itself, so that one that is added later is not forgotten
  const found = await a.s.t.asAdmin(
    (admin) => admin<{ name: string }[]>`
      select p.proname as name from pg_proc p
       where p.pronamespace = 'churngrid'::regnamespace and p.prosecdef and p.proretset
         and p.proargnames @> array['org_id', 'workspace_id'] and strpos(p.prosrc, 'churngrid.closed(') = 0`,
  );
  expect(found.map((f) => f.name).sort()).toEqual(Object.keys(ALSO_WHILE_CLOSED));
  const due = async () =>
    (
      await a.s.t.db.withoutTenant((tx) =>
        tx.execute<{ workspace_id: string }>(
          sql`select workspace_id from churngrid.scores_due(now() + interval '1 day')`,
        ),
      )
    ).map((d) => d.workspace_id);
  const place = await opened(harbour.place, ireland.workspaceId);
  expect(await due()).toContain(ireland.workspaceId);
  await auth.closing.ask(place, { name: 'Ireland' });
  expect(await due()).not.toContain(ireland.workspaceId);
  await auth.closing.cancel(place);
  expect(await due()).toContain(ireland.workspaceId);
});

it('removes nothing before its 30 days are over, whatever the clocks say', async () => {
  const [before, had] = [await everyRow(), await files()];
  const place = await opened(harbour.place, uk.workspaceId);
  await auth.closing.ask(place, { name: 'UK clients' });
  let worker = makeWorker();
  await worker.count();
  const look = async () => {
    await worker.count();
    await worker.removeDue();
    return waiting();
  };
  passed += MINUTE;
  await later(MINUTE);
  expect(await look()).toEqual([{ waited: MINUTE, due: false, removing: false }]);

  // The clock of the database is put 40 days ahead, and only a minute has gone by
  passed += MINUTE;
  await later(40 * DAY);
  expect(await look()).toEqual([{ waited: 2 * MINUTE, due: true, removing: false }]);
  // And put back again
  passed += MINUTE;
  await a.s.t.asAdmin((admin) => admin`update churngrid.deletions set looked_at = now() + interval '40 days'`);
  expect(await look()).toMatchObject([{ waited: 2 * MINUTE, removing: false }]);
  // The worker thinks that it slept for a year, and the database does not
  passed += 365 * DAY;
  await later(MINUTE);
  const [slept] = await look();
  expect(slept).toMatchObject({ removing: false });
  expect(slept?.waited).toBeGreaterThanOrEqual(3 * MINUTE);
  expect(slept?.waited).toBeLessThan(5 * MINUTE);

  // It was stopped for two months. Nobody could cancel then, so that does not count
  await later(60 * DAY);
  passed = 12 * MINUTE;
  worker = makeWorker();
  expect(await look()).toEqual([{ waited: slept?.waited, due: true, removing: false }]);
  // Two workers at once do not count twice
  const second = makeWorker();
  await second.count();
  passed += MINUTE;
  await later(MINUTE);
  await worker.count();
  await second.count();
  const [both] = await waiting();
  expect(both?.waited).toBeGreaterThanOrEqual((slept?.waited ?? 0) + MINUTE);
  expect(both?.waited).toBeLessThan((slept?.waited ?? 0) + 2 * MINUTE);

  // Nor can anything else begin it, by mistake or on purpose
  const begin = a.s.t.asAdmin((admin) => admin`update churngrid.deletions set removing_since = now()`);
  await expect(begin).rejects.toThrow('violates check constraint');
  const inUk = <T>(work: Parameters<typeof a.s.t.db.withTenant<T>>[1]) => a.s.t.db.withTenant(uk, work);
  for (const set of [sql`waited = 2592000000`, sql`removing_since = now()`])
    await expect(inUk((tx) => tx.execute(sql`update churngrid.deletions set ${set}`))).rejects.toMatchObject({
      cause: { code: '42501' },
    });
  await expect(inUk((tx) => tx.execute(sql`select churngrid.ledger_forget()`))).rejects.toMatchObject({
    cause: { message: expect.stringContaining('not being removed') },
  });
  expect(await inUk((tx) => tx.delete(schema.workspaces).returning())).toEqual([]);

  expect(log).toEqual([]);
  await auth.closing.cancel(place);
  await auth.closing.stillOpen(place);
  expect(await wronglyGone(before, [])).toEqual([]);
  expect(await files()).toEqual(had);
});

it('removes one of two workspaces, also after it was stopped half way, and the other still works', async () => {
  const before = await everyRow();
  const kept = (await files()).filter((path) => !path.startsWith(folder(uk)));
  expect(await files(folder(uk))).toHaveLength(4);
  const place = await opened(harbour.place, uk.workspaceId);
  await auth.closing.ask(place, { name: 'UK clients' });
  // Asked again, it waits for the whole 30 days again
  expect(await waiting()).toEqual([{ waited: 0, due: false, removing: false }]);
  let worker = makeWorker();
  await thirtyDays(worker);

  const spy = vi.spyOn(a.s.store, 'removeWorkspace').mockRejectedValueOnce(new Error('Storage did not answer'));
  await worker.removeDue();
  spy.mockRestore();
  const what = { org: harbour.orgId, workspace: uk.workspaceId };
  expect(log).toEqual([{ event: 'deletion-failed', ...what, error: 'Error' }]);
  expect(await waiting()).toMatchObject([{ removing: true }]);
  await expect(auth.closing.cancel(place)).rejects.toThrow('too late');
  // Another worker goes on with it
  log.length = 0;
  worker = makeWorker();
  await worker.removeDue();
  expect(log).toEqual([{ event: 'workspace-deleted', ...what }]);
  // HubSpot heard it while everything was still there, both times
  expect(disconnected).toHaveLength(2);
  for (const { workspace, rows } of disconnected) {
    expect(workspace).toBe(uk.workspaceId);
    expect(rows).toBeGreaterThan(20);
  }

  const left = await rowsWith([uk.workspaceId]);
  expect(new Set(left.map((r) => r.table))).toEqual(new Set(['ledger_entries']));
  const trail = await a.s.t.asAdmin(
    (admin) => admin`select chain, type, text, detail from churngrid.ledger_entries
      where ref = ${uk.workspaceId} order by seq desc`,
  );
  // All that is left is what the organisation itself wrote down
  expect(new Set(trail.map((e) => e.chain))).toEqual(new Set([harbour.orgId]));
  expect(trail).toHaveLength(left.length);
  expect(trail[0]).toMatchObject({
    type: 'workspace.deleted',
    detail: { name: 'UK clients', entries: expect.any(Number), last: expect.stringMatching(/^[0-9a-f]{64}$/) },
  });
  expect(await files(folder(uk))).toEqual([]);
  expect(await files()).toEqual(kept);
  expect(await wronglyGone(before, [uk.workspaceId])).toEqual([]);
  expect(await auth.organisations.open(harbour.place, uk.workspaceId)).toBeUndefined();
  // Nothing is left to do
  log.length = 0;
  await worker.removeDue();
  expect(log).toEqual([]);
  await stillWorks();
});

it('removes one of two organisations, also over several turns, and the other still works', async () => {
  const before = await everyRow();
  const kept = (await files()).filter((path) => !path.startsWith(`org/${tidewell.orgId}/`));
  const people = await a.s.t.asAdmin(
    (admin) => admin<{ id: string; email: string }[]>`select u.id, u.email from churngrid.users u
      join churngrid.memberships m on m.user_id = u.id where m.org_id = ${tidewell.orgId}`,
  );
  // The one who signed up, and the one whom the filling made
  expect(people).toHaveLength(2);
  const sessions = await a.s.t.asAdmin(
    (admin) =>
      admin<{ id: string }[]>`select id from churngrid.sessions where user_id = any (${people.map((p) => p.id)})`,
  );
  const theirs = [
    ...[tidewell.orgId, payroll.workspaceId, pensions.workspaceId],
    ...people.flatMap((p) => [p.id, p.email]),
    ...sessions.map((s) => s.id),
  ];
  await auth.closing.ask(proved(tidewell.place), { name: 'Tidewell Payroll' });
  const worker = makeWorker();
  await thirtyDays(worker);

  // Its turn is over once the files of the first workspace are gone
  const turn = new AbortController();
  const remove = a.s.store.removeWorkspace.bind(a.s.store);
  const spy = vi.spyOn(a.s.store, 'removeWorkspace').mockImplementation(async (tenant) => {
    turn.abort();
    return remove(tenant);
  });
  await worker.removeDue(turn.signal);
  spy.mockRestore();
  expect(log).toEqual([]);
  expect(await waiting()).toMatchObject([{ removing: true }]);
  expect(await auth.organisations.enter(tidewell.place.session, tidewell.orgId, FROM)).toBeUndefined();
  expect((await rowsWith([tidewell.orgId])).length).toBeGreaterThan(20);

  await worker.removeDue();
  expect(log).toEqual([{ event: 'organisation-deleted', org: tidewell.orgId }]);
  expect(await rowsWith(theirs)).toEqual([]);
  expect(await files(`org/${tidewell.orgId}/`)).toEqual([]);
  expect(await files()).toEqual(kept);
  expect(await wronglyGone(before, theirs)).toEqual([]);
  await expect(auth.signIn({ email: tidewell.email, password: PASSWORD }, FROM)).rejects.toThrow();
  log.length = 0;
  await worker.removeDue();
  expect(log).toEqual([]);
  await stillWorks();
});
