import { Actions } from '@churngrid/actions';
import { newId } from '@churngrid/contract';
import { eq, inArray, schema, sql } from '@churngrid/db';
import { check } from '@churngrid/ledger';
import { Records } from '@churngrid/maps';
import { CannotDo } from '@churngrid/queue';
import { Reports, reportWork } from '@churngrid/reports';
import type { Item } from '@churngrid/storage';
import { makeMember } from '@churngrid/testing';
import { allWork, Watching } from '@churngrid/watching';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Health } from '../../health/src/index.ts';
import { csv } from '../../maps/test/start.ts';
import { clients, HEAD } from '../../models/test/clients.ts';
import { Batches, SingleScores } from '../../scores/src/index.ts';
import { COUNT } from '../../scores/test/calls.ts';
import { startScores } from '../../scores/test/start.ts';
import { tidy } from '../../sources/src/index.ts';
import { fault, looked, send, settled } from '../../sources/test/start.ts';
import type { RequestPage } from '../src/index.ts';
import { places } from './search.ts';
import { startPrivacy } from './start.ts';

const {
  actions,
  hubspotCalls,
  jobs,
  ledgerEntries,
  notifications,
  recordChanges,
  recordRequests,
  runs,
  singleScores,
  snapshots,
  sources,
} = schema;
let a: Awaited<ReturnType<typeof startScores>>;
let p: Awaited<ReturnType<typeof startPrivacy>>;
let made: Awaited<ReturnType<typeof a.live>>;
let single: SingleScores;
let batches: Batches;
let records: Records;
let reports: Reports;
/** A finished report that names them. */
let report: Awaited<ReturnType<Reports['report']>>;
/** Somebody who is still a client, and what they are called in every table. */
let gone: { id: string; name: string; words: string[] };
let left: string;
beforeAll(async () => {
  a = await startScores((o) => ({ ...allWork(o), ...reportWork(o) }));
  reports = new Reports({ ...a.s.parts, people: async () => [] });
  p = await startPrivacy(a.s, a.engined);
  single = new SingleScores(a.engined, a.s.copies);
  batches = new Batches(a.engined, a.s.copies);
  records = new Records(a.engined, async () => {});
});
afterAll(async () => {
  await p?.stop();
  await a?.stop();
});
const inside = <T>(work: Parameters<typeof a.s.t.db.withTenant<T>>[1]) => a.s.t.db.withTenant(made.who, work);

/** Scores some of them together, as another system would. */
async function together(...ids: string[]) {
  const lines = ids.map((id) => JSON.stringify({ record: { 'Client ID': id, 'Company Name': `Name of ${id}` } }));
  async function* sent() {
    yield Buffer.from(lines.join('\n'));
  }
  const { batch_id: id } = await batches.send(made.who, { goal: made.goal, lines: sent(), retry: () => undefined });
  await expect.poll(async () => (await batches.one(made.who, id)).working, { timeout: 60_000 }).toBe(false);
  return id;
}
const put = (id: string) =>
  records.put(made.who, { table: 'Clients', id, record: { 'Client ID': id, 'Company Name': gone.name } });
const anotherWay = (id: string) => id.toLowerCase().replace('-', ' ');
/** Something that happens once, just before a file is read that this is true of. */
function before(which: (item: Item) => boolean, act: () => Promise<unknown>) {
  const pass = a.s.store.pass.bind(a.s.store);
  const spy = vi.spyOn(a.s.store, 'pass').mockImplementation(async (to, item, ...more) => {
    if (which(item)) {
      spy.mockRestore();
      await act();
    }
    return pass(to, item, ...more);
  });
}
/** Scores somebody of whom another system sends everything. */
const scoreSent = (id: string, name: string) => {
  const facts = { 'Support Plan': 'None', Seats: 12, 'Client Since': '2025-03-14', 'Monthly Fee': 480 };
  return single.score(made.who, { sent: { record: { 'Client ID': id, 'Company Name': name, ...facts }, related: {} } });
};
/** A report about last month, as if everybody had been scored at its end. */
async function reported() {
  const { who, goal, page } = made;
  const now = new Date();
  const last = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 0)).toISOString().slice(0, 10);
  const [run] = await inside((tx) => tx.select().from(runs));
  const on = (day: string) =>
    a.s.t.asAdmin((admin) => admin`update churngrid.runs set day = ${day} where id = ${page.run?.id ?? ''}`);
  await on(last);
  await reports.make(who, { goal, month: last.slice(0, 7) });
  await expect.poll(async () => (await reports.page(who, made.goal)).working, { timeout: 60_000 }).toBeNull();
  report = await reports.report(who, (await reports.page(who, made.goal)).reports[0]?.id ?? '');
  await on(run?.day ?? '');
}
let file: string;
/** Once the newest run was looked at. */
const lookedAhead = async () => {
  const watching = new Watching(a.s.parts);
  await expect
    .poll(async () => (await watching.forecast(made.who, made.goal)).working, { timeout: 60_000, interval: 200 })
    .toBe(false);
  return (await watching.forecast(made.who, made.goal)).look.said?.result;
};

it('starts with clients that are scored', async () => {
  made = await a.live();
  expect(made.page.first).not.toEqual([]);
}, 300_000);
it('finds everything about a client, before anybody confirms', async () => {
  const { who, goal, page } = made;
  const [first, second] = page.first;
  if (!first || !second) throw new Error('Nobody was scored');
  left = second.id;
  gone = { id: first.id, name: first.name, words: [first.id, first.name, first.id.replace('C-', 'c ')] };
  await single.score(who, { id: gone.id });
  await a.scores.rows(who, { record: gone.id });
  await put(gone.id);
  await expect(put(anotherWay(gone.id))).rejects.toThrow('Fix the ID and send it again');
  file = await together(gone.id, left);
  await together(left);
  const act = (record: string, note: string) =>
    new Actions(a.s.parts).create(
      who,
      { goal, records: [record], kind: 'call', owner: null, due: new Date().toISOString().slice(0, 10), note },
      {},
    );
  await act(gone.id, 'Ask how they are');
  await act(left, `Knows ${gone.name} well`);
  expect((await lookedAhead())?.movers.map((m) => m.record)).toContain(gone.id);
  await a.s.t.asAdmin(async (admin) => {
    const said = `It finds ${gone.name} in time`;
    await admin`update churngrid.promotions set reason = ${said}`;
    await admin`update churngrid.model_versions set note = ${said}`;
    await admin`update churngrid.setting_versions set note = ${said}`;
    await admin`update churngrid.workspaces set about = ${said}`;
    // As a comparison of two versions leaves it (FR-99)
    const moved = JSON.stringify({ moved: [{ id: gone.id, first: 0.1, second: 0.4 }] });
    await admin`insert into churngrid.jobs (id, org_id, workspace_id, kind, actor, status, result, finished_at)
                select ${newId('job')}, org_id, id, 'compare', '{}', 'done', ${moved}::text::jsonb, now()
                  from churngrid.workspaces where id = ${who.workspaceId}`;
  });
  await reported();
  const found = await places(a.s, who, gone.words);
  const tables = [
    'actions',
    'batches',
    'jobs',
    'ledger_entries',
    'promotions',
    'record_changes',
    'scores',
    'single_scores',
  ];
  for (const table of [...tables, 'model_versions', 'setting_versions', 'watches', 'workspaces'])
    expect(found).toContain(table);
  for (const folder of ['snapshots/', 'datasets/', 'runs/', 'batches/', report.id])
    expect(found.join()).toContain(folder);

  expect((await p.found(who, goal, 'C-0')).problem).toMatch(/^No client here has this as its ID or its name/);
  const named = await p.found(who, goal, gone.name);
  expect(named).toMatchObject({ state: 'ready', record: gone.id });
  await p.privacy.close(who, named.id);
  const request = await p.found(who, goal, gone.id);
  expect(request).toMatchObject({
    ...{ state: 'ready', name: null, record: gone.id },
    found: {
      name: gone.name,
      tables: [
        { name: 'Clients', rows: 1, all: 1, by: ['Client ID'] },
        { name: 'Calls', rows: 4, all: 4, by: ['Client Ref'] },
      ],
      ...{ scores: 1, single: 1, actions: 1, later: 1, batches: 1, reports: ['REP-001'], similar: [] },
      versions: [{ number: 1, stage: 'live' }],
    },
  });
  expect(await fault(p.privacy.confirm(who, { id: request.id, typed: left }))).toBeDefined();
  await p.privacy.close(who, request.id);
});

it('gives a copy of everything about a client', async () => {
  const { who, goal } = made;
  const { id } = await p.found(who, goal, gone.id, 'export');
  const { body } = await p.privacy.download(who, id);
  const parts: Buffer[] = [];
  for await (const part of body) parts.push(part);
  const copy = JSON.parse(Buffer.concat(parts).toString());
  expect(copy).toMatchObject({
    record: { id: gone.id, name: gone.name },
    tables: [
      { table: 'Clients', rows: [{ 'Client ID': gone.id, 'Company Name': gone.name }] },
      { table: 'Calls', rows: Array(4).fill({ 'Client Ref': gone.words[2] }) },
    ],
    questions: [
      {
        ids: [gone.id],
        scores: [{ name: gone.name }],
        single_scores: [{ asked_through: 'Console' }],
        actions: [{ kind: 'call' }],
      },
    ],
  });
  const files = async () => (await places(a.s, who, gone.words)).filter((place) => place.startsWith('exports/'));
  expect(await files()).toHaveLength(1);
  await p.privacy.close(who, id);
  expect(await files()).toEqual([]);
});

it('leaves nothing but the ID in the audit trail', async () => {
  const { who, goal } = made;
  const before = await a.scores.overview(who);
  const { id } = await p.found(who, goal, gone.id);
  // Whatever arrives after the search goes too
  await put(gone.id);
  await p.privacy.confirm(who, { id, typed: ` ${gone.id} ` });
  expect(await p.ended(who, id)).toMatchObject({
    ...{ state: 'done', name: 'ERA-001', record: null, found: null, problem: null },
    counts: {
      rows: 5,
      tables: 2,
      scores: 2,
      runs: 1,
      datasets: 1,
      batches: 1,
      reports: 1,
      versions: [{ goal, number: 1 }],
    },
  });
  const now = await reports.report(who, report.id);
  expect(now.changed).not.toBeNull();
  expect(now.fingerprint).not.toBe(report.fingerprint);
  expect(now.data.run.records).toBe(report.data.run.records - 1);
  expect(now.data.top).toEqual(report.data.top.filter((r) => r.id !== gone.id));
  await a.scored(who);
  expect((await lookedAhead())?.records).toBe((before.run?.records ?? 0) - 1);
  expect(await inside((tx) => tx.select({ note: actions.note }).from(actions))).toEqual([
    { note: 'Knows [erased] well' },
  ]);
  expect(await places(a.s, who, gone.words)).toEqual(['ledger_entries']);
  expect(await inside(check)).toMatchObject({ ok: true });
  const all = await inside((tx) => tx.select().from(ledgerEntries));
  expect(JSON.stringify(all)).not.toContain(gone.name);
  // Its copies say so, each of them once
  expect((await inside((tx) => tx.select().from(snapshots))).map((s) => s.erased)).toEqual([[id], [id]]);
  // The first run has one record less, and everything that says what it is made of fits
  const [first] = await inside((tx) => tx.select().from(runs).orderBy(runs.at));
  expect(first?.records).toBe((before.run?.records ?? 0) - 1);
});

it('has forgotten it wherever something is remembered for a while', async () => {
  const { who } = made;
  expect(await fault(a.scores.client(who, { record: gone.id }))).toBeDefined();
  expect(JSON.stringify(await a.scores.rows(who, { record: gone.id }))).not.toContain(gone.name);
  await expect(single.score(who, { id: gone.id })).rejects.toThrow('No active client');
  await expect(
    single.score(who, { sent: { record: { 'Client ID': gone.id, 'Company Name': 'x' }, related: {} } }),
  ).rejects.toMatchObject({
    errors: [{ message: 'The client with this ID was erased here, so it cannot be scored.' }],
  });
  expect(await single.score(who, { id: left })).toMatchObject({ record: left });
});

it('takes nothing more about it from another system', async () => {
  const { who } = made;
  await expect(put(gone.id)).rejects.toThrow('This was erased here');
  // As it was refused while the client was still known
  await expect(put(anotherWay(gone.id))).rejects.toThrow('nearly the same ID was erased here');
  await expect(batches.one(who, file)).rejects.toThrow('This is not here');
  const { result } = await batches.one(who, await together(gone.id, left));
  expect(result).toMatchObject({ scored: 1, wrong: [{ row: 1, id: null }] });
  expect(await places(a.s, who, gone.words)).toEqual(['ledger_entries']);
});

/** The clients again, with some that only another system knew. */
async function copyWith(...more: [id: string, name: string][]) {
  const { who } = made;
  const [source] = await inside((tx) => tx.select().from(sources).orderBy(sources.createdAt));
  const rows = clients({ count: COUNT }).map((row) => row.slice(0, -1));
  // Without somebody new it could be the same copy again
  const [like] = rows;
  if (!source || !like) throw new Error('Nothing to copy');
  for (const [id, name] of more) rows.push([id, name, ...like.slice(2)]);
  const upload = await send(a.s, who, 'Clients.csv', csv(HEAD.slice(0, -1), rows), 2);
  await looked(a.s, who, upload);
  await a.s.sources.replace(who, { id: source.id, upload });
  expect(await settled(a.s, who, source.id)).toMatchObject({ status: 'ok' });
  await a.scored(who);
  await a.s.t.asAdmin((admin) => admin`update churngrid.uploads set expires_at = now()`);
  await a.s.store.removeUpload(who, upload);
}
it('erases one that only another system has sent, however the source will write it', async () => {
  const { who, goal } = made;
  const sent = { 'Company Name': 'Quillfern Ltd', Seats: 4 };
  await records.put(who, { table: 'Clients', id: 'new 77', record: sent });
  // Others who score it write the ID in ways of their own
  await scoreSent('NEW-77', 'Quillfern Ltd');
  await together('NEW.77', left);
  const all = { same: ['NEW-77', 'NEW.77'] };
  const { id, record, alike, found } = await p.chosen(who, goal, 'Quillfern Ltd', all);
  expect(record).toBe('new 77');
  expect(new Map(alike.map((l) => [l.id, l.places.map((place) => place.where)]))).toEqual(
    new Map([
      ['new 77', ['waiting', 'sent']],
      ['NEW-77', ['single']],
      ['NEW.77', ['batches']],
    ]),
  );
  expect(found).toMatchObject({ name: 'Quillfern Ltd', tables: [], later: 1, single: 1, batches: 1 });
  const copy = await p.chosen(who, goal, 'new 77', { ...all, kind: 'export' });
  const [question] = (await p.held(who, copy.id)).questions;
  expect(question.ids.sort()).toEqual(['new 77', 'NEW-77', 'NEW.77'].sort());
  expect(question.single_scores).toHaveLength(1);
  await p.privacy.close(who, copy.id);
  // Whoever sends one after the other cannot hold it up
  const late = await together('NEW 77', left);
  const { orgId, workspaceId } = who;
  const call = { orgId, workspaceId, goalId: goal, portalId: 1, callbackId: 'late', recordId: 'NEW_77' };
  await inside((tx) => tx.insert(hubspotCalls).values(call));
  await p.privacy.confirm(who, { id, typed: 'new 77' });
  expect(await p.ended(who, id)).toMatchObject({ state: 'done', counts: { rows: 0, batches: 2 } });
  await expect(batches.one(who, late)).rejects.toThrow('This is not here');
  await a.scored(who);
  expect(await places(a.s, who, ['new 77', 'NEW-77', 'NEW.77', 'NEW 77', 'NEW_77', 'Quillfern'])).toEqual([
    'ledger_entries',
  ]);
  await expect(records.put(who, { table: 'Clients', id: 'NEW-077', record: sent })).rejects.toThrow('erased here');
  await expect(
    single.score(who, { sent: { record: { 'Client ID': 'NEW-77', ...sent }, related: {} } }),
  ).rejects.toMatchObject({ errors: [{ message: expect.stringContaining('was erased here') }] });
});
it('discards what only another system has sent, and nobody that a copy has (FR-184)', async () => {
  const { who, goal, page } = made;
  const client = page.first[2]?.id ?? '';
  const send = (id: string, name: string) =>
    records.put(who, { table: 'Clients', id, record: { 'Company Name': name, Seats: 4 } });
  await send('made 1', 'Imaginary Ltd');
  await send('made 2', 'Imaginary Ltd');
  await records.put(who, { table: 'Clients', id: client, record: { Seats: 5 } });
  const changes = (id: string) => inside((tx) => tx.select().from(recordChanges).where(eq(recordChanges.recordId, id)));
  const [one] = await changes('made 1');
  if (!one) throw new Error('Nothing was sent');
  const table = one.tableId;
  // As if it had come before the copy that writes it another way
  const given = { 'Client ID': anotherWay(client), Seats: 5 };
  await inside((tx) => tx.insert(recordChanges).values({ ...one, recordId: anotherWay(client), given }));
  await a.scores.scoreEveryone(who, { goal });
  await a.scored(who);
  await scoreSent('made 1', 'Imaginary Ltd');
  const batch = await together('made 2', client);
  const copy = await p.found(who, goal, 'made 1', 'export');
  expect(copy.state).toBe('ready');
  expect(await places(a.s, who, ['Imaginary'])).toContain('scores');

  const counted = await p.privacy.sent(who, table);
  expect(counted).toMatchObject({ records: 2, working: false, failed: false });
  await send('made 3', 'Fenwolde Ltd');
  const discard = async (at: string) => {
    await p.privacy.discard(who, { table, at });
    await expect.poll(async () => (await p.privacy.sent(who, table)).working, { timeout: 60_000 }).toBe(false);
    return p.privacy.sent(who, table);
  };
  // What came after they were counted stays
  expect(await discard(counted.at)).toMatchObject({ records: 1, failed: false });
  expect(await places(a.s, who, ['Imaginary', 'made 1', 'made 2'])).toEqual(['ledger_entries']);
  await expect(batches.one(who, batch)).rejects.toThrow('This is not here');
  await expect(a.s.store.open(who, { kind: 'export', request: copy.id })).rejects.toThrow();
  for (const id of ['made 3', client, anotherWay(client)]) expect(await changes(id)).toHaveLength(1);
  expect((await a.scores.client(who, { record: client })).client.id).toBe(client);
  const entries = () =>
    inside((tx) =>
      tx.select().from(ledgerEntries).where(eq(ledgerEntries.type, 'privacy.discarded')).orderBy(ledgerEntries.seq),
    );
  expect((await entries()).at(-1)).toMatchObject({
    text: '2 records of Clients that only another system had sent were discarded',
    detail: { records: 2, scores: 3, batches: 1 },
  });

  // Nothing is blocked, and one that stopped half way can be done again
  await send('made 1', 'Imaginary Ltd');
  const open = inArray(jobs.status, ['waiting', 'running']);
  const quiet = () => expect.poll(() => inside((tx) => tx.$count(jobs, open)), { timeout: 60_000 }).toBe(0);
  await quiet();
  await a.scores.scoreEveryone(who, { goal });
  await a.scored(who);
  // The looks ahead and back read the run too
  await quiet();
  before(
    ({ kind }) => kind === 'run',
    async () => {
      throw new CannotDo('Storage did not answer.');
    },
  );
  const { at } = await p.privacy.sent(who, table);
  expect(await discard(at)).toMatchObject({ records: 2, failed: true });
  expect((await entries()).at(-1)?.text).toBe('Discarding what another system sent about Clients did not finish');
  expect(await discard(at)).toMatchObject({ records: 0, failed: false });
  await a.scored(who);
  expect(await places(a.s, who, ['Imaginary', 'made 1', 'Fenwolde'])).toEqual(['ledger_entries']);
  await inside((tx) => tx.delete(recordChanges).where(eq(recordChanges.recordId, anotherWay(client))));
}, 120_000);
it('goes through thousands of ways to write one ID, some at a time', async () => {
  const { who, goal } = made;
  await records.put(who, { table: 'Clients', id: 'MANY-5', record: { 'Company Name': 'Manyways Ltd' } });
  // As if they had been scored before only a few were taken
  await a.s.t.asAdmin(
    (admin) => admin`
      insert into churngrid.single_scores (id, org_id, workspace_id, goal_id, version_id, at, record_id, person, route, sent, chance, answer)
      select 'scr_' || lpad(n::text, 26, '0'), org_id, workspace_id, goal_id, version_id, at, 'MANY' || repeat('.', n) || '5', person, route, sent, chance, '{}'
        from (select * from churngrid.single_scores where goal_id = ${goal} limit 1) one, generate_series(1, 120) n`,
  );
  const open = (page: RequestPage) => page.alike.flatMap((l) => (l.same === null ? l.id : []));
  const first = await p.found(who, goal, 'MANY-5');
  expect(first).toMatchObject({ state: 'choosing', ways: { same: 1, other: 0, open: 120 } });
  const shown = open(first);
  expect(shown).toHaveLength(50);
  expect(await fault(p.privacy.choose(who, { id: first.id, same: shown.slice(1), other: [], rest: 'same' }))).toBe(
    'Say whose this ID is.',
  );
  await p.privacy.choose(who, { id: first.id, same: shown, other: [] });
  const next = await p.privacy.request(who, first.id);
  expect(next).toMatchObject({ state: 'choosing', ways: { same: 51, other: 0, open: 70 } });
  expect(open(next).some((id) => shown.includes(id))).toBe(false);
  await p.privacy.choose(who, { id: first.id, same: open(next), other: [], rest: 'same' });
  expect(await p.ended(who, first.id)).toMatchObject({ state: 'ready', ways: { same: 121, open: 0 } });
  await p.privacy.confirm(who, { id: first.id, typed: 'MANY-5' });
  expect(await p.ended(who, first.id)).toMatchObject({ state: 'done', counts: { scores: 120 } });
  await a.scored(who);
  expect(await inside((tx) => tx.$count(singleScores, sql`${singleScores.recordId} like 'MANY%'`))).toBe(0);
}, 120_000);
it('stops when another ID comes at the last moment, and takes nothing more once it is blocked', async () => {
  const { who, goal } = made;
  const sent = { 'Company Name': 'Thornwick Ltd', Seats: 4 };
  const admin = await makeMember(a.s.t, who.orgId, 'admin');
  await records.put(who, { table: 'Clients', id: 'new 99', record: sent });
  const first = await p.found(who, goal, 'new 99');
  const [clients] = await inside((tx) => tx.select().from(recordChanges).where(eq(recordChanges.recordId, 'new 99')));
  // The IDs were listed already when the rows of other tables are read
  before(
    (item) => item.kind === 'snapshot' && item.table !== clients?.tableId,
    async () => {
      await scoreSent('NEW-99', 'Thornwick Ltd');
      await records.put(who, { table: 'Clients', id: 'new 99', record: { Seats: 5 } });
    },
  );
  await p.privacy.confirm(who, { id: first.id, typed: 'new 99' });
  expect(await p.ended(who, first.id)).toMatchObject({
    ...{ state: 'failed', record: null, problem: expect.stringContaining('Nothing was erased') },
  });
  // Searching again is another request, so nothing would ever end a notice that lasts
  const told = await inside((tx) => tx.select().from(notifications).where(eq(notifications.ref, first.id)));
  expect(told.map((n) => [n.kind, n.userId])).toEqual([['erasure.stopped', admin]]);
  expect(await inside((tx) => tx.$count(recordChanges, eq(recordChanges.recordId, 'new 99')))).toBe(1);

  const { id } = await p.chosen(who, goal, 'new 99', { same: ['NEW-99'] });
  // The runs are only read once it is blocked
  before(
    ({ kind }) => kind === 'run',
    async () => {
      for (const other of ['new 99', 'NEW-099'])
        await expect(records.put(who, { table: 'Clients', id: other, record: sent })).rejects.toThrow('erased here');
      await expect(scoreSent('NEW.99', 'Thornwick Ltd')).rejects.toMatchObject({
        errors: [{ message: expect.stringContaining('was erased here') }],
      });
      throw new CannotDo('Storage did not answer.');
    },
  );
  await p.privacy.confirm(who, { id, typed: 'new 99' });
  expect(await p.ended(who, id)).toMatchObject({ state: 'failed', problem: 'Storage did not answer.' });
  await p.privacy.again(who, id);
  expect(await p.ended(who, id)).toMatchObject({ state: 'done' });
  await a.scored(who);
  expect(await places(a.s, who, ['new 99', 'NEW-99', 'Thornwick'])).toEqual(['ledger_entries']);
}, 120_000);
it('asks again when a copy has brought it by an ID that is written another way', async () => {
  const { who, goal } = made;
  await records.put(who, { table: 'Clients', id: 'new 88', record: { 'Company Name': 'Rushmere Ltd', Seats: 4 } });
  await a.scores.scoreEveryone(who, { goal });
  await a.scored(who);
  const first = await p.found(who, goal, 'new 88');
  expect(first.found).toMatchObject({ name: 'Rushmere Ltd', tables: [], scores: 1, later: 1 });
  await copyWith(['NEW-88', 'Rushmere Ltd']);
  await p.privacy.confirm(who, { id: first.id, typed: 'new 88' });
  expect(await p.ended(who, first.id)).toMatchObject({ state: 'failed', record: null });
  const { id } = await p.chosen(who, goal, 'new 88', { same: ['NEW-88'] });
  // Whoever searched for the other one, and called this one somebody else
  const other = await p.chosen(who, goal, 'NEW-88', { other: ['new 88'], kind: 'export' });
  await p.privacy.confirm(who, { id, typed: 'new 88' });
  expect(await p.ended(who, id)).toMatchObject({ state: 'done', counts: { rows: 1 } });
  expect(await inside((tx) => tx.$count(recordRequests, eq(recordRequests.id, other.id)))).toBe(0);
  await a.scored(who);
  expect(await places(a.s, who, ['new 88', 'NEW-88', 'Rushmere'])).toEqual(['ledger_entries']);
}, 120_000);

const rowsOfCopies = async () => {
  const copies = await inside((tx) => tx.select().from(snapshots).orderBy(snapshots.takenAt));
  return copies.filter((c) => c.sourceId === copies[0]?.sourceId).map((c) => c.rows);
};
const back: [string, string][] = [
  ['C-9999', 'Somebody New'],
  ['NEW-77', 'Quillfern Ltd'],
  ['NEW-88', 'Rushmere Ltd'],
  ['new 88', 'Rushmere Ltd'],
  ['NEW-088', 'Larkmoor Ltd'],
];
it('does not bring them back with the next copy, and says who else was left out', async () => {
  const { who, goal } = made;
  await copyWith(...back);
  // Everybody and somebody new, but nobody who was erased, or who is only like one
  expect(await rowsOfCopies()).toEqual([COUNT - 1, COUNT - 1, COUNT]);
  expect(await places(a.s, who, [...gone.words, 'Quillfern', 'Rushmere', 'Larkmoor'])).toEqual(['ledger_entries']);
  expect((await p.privacy.page(who)).out).toMatchObject([{ name: 'Clients', rows: 1 }]);
  expect((await new Health(a.s.parts, a.s.copies).page(who, goal)).found?.problems).toContainEqual(
    expect.objectContaining({ kind: 'left out', title: '1 row of Clients was left out' }),
  );
});
it('lets one in that is somebody else, and never one that was erased', async () => {
  const { who } = made;
  const table = (await p.privacy.page(who)).out[0]?.table ?? '';
  const letIn = (id: string) => p.privacy.letIn(who, { table, id });
  for (const id of ['NEW-88', 'new 77', gone.id])
    expect(await fault(letIn(id))).toBe('This very ID was erased, so it stays out for good.');
  expect(await fault(letIn('C-9999'))).toBe('Nothing keeps this ID out of Clients.');
  await letIn(' NEW-088 ');
  expect(await fault(letIn('NEW-088'))).toBe('Nothing keeps this ID out of Clients.');
  const [entry] = await inside((tx) => tx.select().from(ledgerEntries).where(eq(ledgerEntries.type, 'privacy.let_in')));
  expect(entry).toMatchObject({ text: 'An ID like an erased one was let in to Clients', ref: null });
  // At once for another system, and only under this very ID
  await records.put(who, { table: 'Clients', id: 'NEW-088', record: { 'Company Name': 'Larkmoor Ltd' } });
  await expect(records.put(who, { table: 'Clients', id: 'NEW 88', record: { Seats: 4 } })).rejects.toThrow(
    'erased here',
  );
  await copyWith(...back);
  expect((await rowsOfCopies()).at(-1)).toBe(COUNT + 1);
  expect((await p.privacy.page(who)).out).toMatchObject([{ rows: 0 }]);
});

it('refuses a version that learned from it, once the time to replace it is over', async () => {
  const { who, goal } = made;
  expect((await p.privacy.page(who)).versions).toMatchObject([{ number: 1, stage: 'live' }]);
  await a.trained(who, goal);
  await a.putLive(who, goal, 2, 1);
  await a.s.t.asAdmin(
    (admin) => admin`update churngrid.model_versions set replace_by = replace_by - interval '31 days'`,
  );
  await expect(a.putLive(who, goal, 1, 2)).rejects.toThrow('This version learned from a record that was erased');
  await a.scored(who);
  expect(await places(a.s, who, gone.words)).toEqual(['ledger_entries']);
});

it('asks about an ID that only scoring runs still know, also once the source and its copies have gone', async () => {
  const { who, goal } = made;
  // Runs can be kept for longer than copies
  await a.s.t.asAdmin(
    (admin) => admin`
      insert into churngrid.scores (org_id, workspace_id, goal_id, run_id, at, record_id, name, rank, chance, reasons)
      select org_id, workspace_id, goal_id, run_id, at, ${anotherWay(left)}, 'Before Ltd', rank + 1000, chance, reasons
        from churngrid.scores where record_id = ${left} and workspace_id = ${who.workspaceId} order by at limit 1`,
  );
  const about = async () => {
    const { id, alike } = await p.found(who, goal, left, 'export');
    await p.privacy.close(who, id);
    return alike.map((l) => ({ id: l.id, same: l.same, where: l.places.map((place) => place.where) }));
  };
  const before = { id: anotherWay(left), same: null, where: ['runs'] };
  expect(await about()).toContainEqual(before);
  const { id, state } = await p.found(who, goal, left, 'export');
  expect(state).toBe('choosing');
  // Another one comes while they think about the first
  const third = left.replace('-', '.');
  await scoreSent(third, 'Third Ltd');
  await p.privacy.choose(who, { id, same: [], other: [before.id] });
  const again = await p.ended(who, id);
  expect(again.state).toBe('choosing');
  expect(again.alike.filter((l) => l.same === null).map((l) => l.id)).toEqual([third]);
  await p.privacy.choose(who, { id, same: [], other: [third] });
  expect((await p.ended(who, id)).state).toBe('ready');
  const held = JSON.stringify(await p.held(who, id));
  for (const name of ['Before Ltd', 'Third Ltd']) expect(held).not.toContain(name);

  await a.s.t.asAdmin(
    (admin) => admin`update churngrid.sources set removed_at = now() - interval '31 days' where org_id = ${who.orgId}`,
  );
  await tidy(a.s.parts, new AbortController().signal);
  const now = await about();
  expect(now).toContainEqual(before);
  expect(now.find((l) => l.id === left)?.where).not.toContain('copies');

  // As if the source had been added again since, and the data map saved with its new table
  const twin = newId('table');
  await a.s.t.asAdmin(async (admin) => {
    const ours = admin`workspace_id = ${who.workspaceId}`;
    const [map] = await admin`select body -> 'map' ->> 'main' as main from churngrid.setting_versions
                               where ${ours} and kind = 'map' order by number desc limit 1`;
    await admin`insert into churngrid.source_tables
      select (jsonb_populate_record(t, jsonb_build_object('id', ${twin}::text, 'name', coalesce(t.name, t.label), 'position', 99))).*
        from churngrid.source_tables t where id = ${map?.main}`;
    await admin`insert into churngrid.setting_versions
      select (jsonb_populate_record(v, jsonb_build_object('number', 99, 'created_at', now(),
               'body', replace(v.body::text, ${map?.main}, ${twin})::jsonb))).*
        from churngrid.setting_versions v where ${ours} and kind = 'map' order by number desc limit 1`;
  });
  expect(await about()).toContainEqual(before);
}, 120_000);
