import { Actions } from '@churngrid/actions';
import { newId } from '@churngrid/contract';
import { eq, schema } from '@churngrid/db';
import { check } from '@churngrid/ledger';
import { Records } from '@churngrid/maps';
import { CannotDo } from '@churngrid/queue';
import { Reports, reportWork } from '@churngrid/reports';
import type { Item } from '@churngrid/storage';
import { allWork, Watching } from '@churngrid/watching';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { csv } from '../../maps/test/start.ts';
import { clients, HEAD } from '../../models/test/clients.ts';
import { Batches, SingleScores } from '../../scores/src/index.ts';
import { COUNT } from '../../scores/test/calls.ts';
import { startScores } from '../../scores/test/start.ts';
import { fault, looked, send, settled } from '../../sources/test/start.ts';
import { places } from './search.ts';
import { startPrivacy } from './start.ts';

const { actions, ledgerEntries, recordChanges, runs, snapshots, sources } = schema;
let a: Awaited<ReturnType<typeof startScores>>;
let p: ReturnType<typeof startPrivacy>;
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
  p = startPrivacy(a.s, a.engined);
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
  const { id, record, found } = await p.found(who, goal, 'Quillfern Ltd');
  expect({ record, found }).toMatchObject({
    record: 'new 77',
    found: {
      ...{ name: 'Quillfern Ltd', tables: [], later: 1, single: 1, batches: 1 },
      ways: { ids: ['new 77', 'NEW-77'], every: true },
    },
  });
  const copy = await p.found(who, goal, 'new 77', 'export');
  let text = '';
  for await (const part of (await p.privacy.download(who, copy.id)).body) text += part;
  expect(JSON.parse(text).questions).toMatchObject([{ ids: ['new 77', 'NEW-77'], single_scores: [{}] }]);
  await p.privacy.close(who, copy.id);
  await p.privacy.confirm(who, { id, typed: 'new 77' });
  expect(await p.ended(who, id)).toMatchObject({ state: 'done', counts: { rows: 0 } });
  await a.scored(who);
  expect(await places(a.s, who, ['new 77', 'NEW-77', 'NEW.77', 'Quillfern'])).toEqual(['ledger_entries']);
  await expect(records.put(who, { table: 'Clients', id: 'NEW-077', record: sent })).rejects.toThrow('erased here');
  await expect(
    single.score(who, { sent: { record: { 'Client ID': 'NEW-77', ...sent }, related: {} } }),
  ).rejects.toMatchObject({ errors: [{ message: expect.stringContaining('was erased here') }] });
});
it('takes what comes while it is looked for, and nothing once it is blocked, also after it has stopped there', async () => {
  const { who, goal } = made;
  const sent = { 'Company Name': 'Thornwick Ltd', Seats: 4 };
  await records.put(who, { table: 'Clients', id: 'new 99', record: sent });
  const { id } = await p.found(who, goal, 'new 99');
  const [clients] = await inside((tx) => tx.select().from(recordChanges).where(eq(recordChanges.recordId, 'new 99')));
  // The main table was searched already when the next one is read
  before(
    (item) => item.kind === 'snapshot' && item.table !== clients?.tableId,
    async () => {
      await scoreSent('NEW-99', 'Thornwick Ltd');
      await records.put(who, { table: 'Clients', id: 'new 99', record: { Seats: 5 } });
      // Its datasets are looked through first of all once it is blocked
      before(
        ({ kind }) => kind === 'dataset',
        async () => {
          for (const other of ['new 99', 'NEW-099'])
            await expect(records.put(who, { table: 'Clients', id: other, record: sent })).rejects.toThrow(
              'erased here',
            );
          await expect(scoreSent('NEW.99', 'Thornwick Ltd')).rejects.toMatchObject({
            errors: [{ message: expect.stringContaining('was erased here') }],
          });
          throw new CannotDo('Storage did not answer.');
        },
      );
    },
  );
  await p.privacy.confirm(who, { id, typed: 'new 99' });
  expect(await p.ended(who, id)).toMatchObject({ state: 'failed', problem: 'Storage did not answer.' });
  expect((await places(a.s, who, ['NEW-99'])).join()).toContain('single_scores');
  await p.privacy.again(who, id);
  expect(await p.ended(who, id)).toMatchObject({ state: 'done' });
  await a.scored(who);
  expect(await places(a.s, who, ['new 99', 'NEW-99', 'Thornwick'])).toEqual(['ledger_entries']);
}, 120_000);
it('also erases one that a copy brings between the search and the erasure, by an ID that it writes another way', async () => {
  const { who, goal } = made;
  await records.put(who, { table: 'Clients', id: 'new 88', record: { 'Company Name': 'Rushmere Ltd', Seats: 4 } });
  await a.scores.scoreEveryone(who, { goal });
  await a.scored(who);
  const { id, found } = await p.found(who, goal, 'new 88');
  expect(found).toMatchObject({ name: 'Rushmere Ltd', tables: [], scores: 1, later: 1 });
  await copyWith(['NEW-88', 'Rushmere Ltd']);
  await p.privacy.confirm(who, { id, typed: 'new 88' });
  expect(await p.ended(who, id)).toMatchObject({ state: 'done', counts: { rows: 1 } });
  await a.scored(who);
  expect(await places(a.s, who, ['new 88', 'NEW-88', 'Rushmere'])).toEqual(['ledger_entries']);
});

it('does not bring them back with the next copy', async () => {
  const { who } = made;
  await copyWith(
    ['C-9999', 'Somebody New'],
    ['NEW-77', 'Quillfern Ltd'],
    ['NEW-88', 'Rushmere Ltd'],
    ['new 88', 'Rushmere Ltd'],
  );
  const copies = await inside((tx) => tx.select().from(snapshots).orderBy(snapshots.takenAt));
  // Everybody and somebody new, but nobody who was erased
  const [first] = copies;
  expect(copies.filter((c) => c.sourceId === first?.sourceId).map((c) => c.rows)).toEqual([
    COUNT - 1,
    COUNT - 1,
    COUNT,
  ]);
  expect(await places(a.s, who, [...gone.words, 'Quillfern', 'Rushmere'])).toEqual(['ledger_entries']);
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
