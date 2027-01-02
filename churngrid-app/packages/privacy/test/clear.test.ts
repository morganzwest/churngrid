/** What a night of clearing leaves, and an erasure by way of names. No version is trained here, so nobody is scored. */
import { type DataMap, type Join, newId } from '@churngrid/contract';
import { eq, schema } from '@churngrid/db';
import { append, check, read } from '@churngrid/ledger';
import { aboutOf } from '@churngrid/maps';
import { CannotDo, enqueue } from '@churngrid/queue';
import { dayOf } from '@churngrid/recipes';
import { firstQuestion, save } from '@churngrid/settings';
import { ageTrail, makeMember } from '@churngrid/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { COLUMNS, calls, clients, csv, startMaps } from '../../maps/test/start.ts';
import { twoRuns } from '../../scores/test/runs.ts';
import { fault, looked, send, settled, somebody, type Workspace } from '../../sources/test/start.ts';
import { clearDue, type Rules, STANDARD } from '../src/index.ts';
import { eraseKept, eraseRest } from '../src/rows.ts';
import { places } from './search.ts';
import { startPrivacy } from './start.ts';

const {
  companyAnswers,
  hubspotCalls,
  jobs,
  ledgerEntries,
  modelVersions,
  nameLinks,
  notifications,
  privacyRules,
  recordChanges,
  recordRequests,
  runs,
  scores,
  settingVersions,
  snapshots,
  suppressedIds,
} = schema;
let a: Awaited<ReturnType<typeof startMaps>>;
let p: Awaited<ReturnType<typeof startPrivacy>>;
let now = new Date();
beforeAll(async () => {
  a = await startMaps();
  // Nothing here asks the engine for anything
  const engined = { ...a.s.parts, engine: a.s.parts.reader, outside: {} as never };
  p = await startPrivacy(a.s, engined, () => now);
});
afterAll(async () => {
  await p?.stop();
  await a?.stop();
});
const inside = <T>(who: Workspace, work: Parameters<typeof a.s.t.db.withTenant<T>>[1]) =>
  a.s.t.db.withTenant(who, work);
const CALLS = ['Call Date', 'Company', 'Line'];
/** Storage fails once, at the first list of parts that this is true of. */
function failAt(which: (table: string) => boolean) {
  const write = a.s.store.write.bind(a.s.store);
  const spy = vi.spyOn(a.s.store, 'write').mockImplementation((to, item, ...more) => {
    if (item.kind !== 'manifest' || !which(item.table)) return write(to, item, ...more);
    spy.mockRestore();
    throw new CannotDo('Storage did not answer.');
  });
}

describe('erasing by way of names', () => {
  let who: Workspace;
  let goal: string;
  let source: string;
  it('starts with names that somebody approved', async () => {
    ({ who, goal } = await a.newcomer());
    await a.add(who, 'Clients', COLUMNS, clients);
    const other = await a.add(who, 'Calls', CALLS, calls);
    source = other.source;
    await a.maps.suggest(who, { goal });
    await a.ready(who);
    await a.maps.approveSame(who, await a.naming(who, goal, other.table));
    const decide = async (name: string, record: string) => {
      await a.maps.decide(who, { ...(await a.naming(who, goal, other.table)), name, record });
      await a.ready(who);
    };
    await decide('Zzyzx Quarry', 'C-1059');
    await decide('Birchalderr', 'C-1001');
    await a.maps.save(who, { goal, note: 'Checked with Juniperfern Ltd' });
    await decide('Birchalderr', 'C-1000');
    await a.maps.save(who, { goal, note: 'That one was somebody else' });
    expect(await places(a.s, who, words)).toEqual(expect.arrayContaining(['name_links', 'setting_versions']));
  }, 180_000);
  const words = ['C-1059', 'Juniperfern', 'Zzyzx', 'ACC559'];

  it('stops half way when a list of parts cannot be written, and says so', async () => {
    const user = await makeMember(a.s.t, who.orgId, 'admin');
    // A copy that got as far as its first table, and waits to go on
    const snapshot = newId('snapshot');
    const copy = await inside(who, async (tx) => {
      const id = await enqueue(tx, who, { kind: 'copy' });
      const runAfter = new Date(Date.now() + 86_400_000);
      await tx
        .update(jobs)
        .set({ runAfter, stages: { start: { snapshot } } })
        .where(eq(jobs.id, id));
      return id;
    });
    const part = { kind: 'snapshot', snapshot, table: newId('table'), part: 0 } as const;
    await a.s.store.write(who, part, Buffer.from('Juniperfern Ltd'));
    // Scores that were being written when the worker was told to stop. The job got its try back
    const run = newId('run');
    const scoring = await inside(who, async (tx) => {
      const id = await enqueue(tx, who, { kind: 'score', refs: { run } });
      const runAfter = new Date(Date.now() + 86_400_000);
      await tx.update(jobs).set({ runAfter }).where(eq(jobs.id, id));
      return id;
    });
    await a.s.t.asAdmin((admin) => admin`update churngrid.jobs set started_at = now() where id = ${scoring}`);
    await a.s.store.write(who, { kind: 'run', run }, Buffer.from('Juniperfern Ltd'));
    expect((await places(a.s, who, words)).join()).toContain(run);

    const request = await p.found(who, goal, 'C-1059');
    expect(request.found).toMatchObject({
      name: 'Juniperfern Ltd',
      tables: [
        { name: 'Clients', rows: 1 },
        { name: 'Calls', rows: 1 },
      ],
      versions: [],
    });
    failAt(() => true);
    await p.privacy.confirm(who, { id: request.id, typed: 'C-1059' });
    expect(await p.ended(who, request.id)).toMatchObject({
      ...{ state: 'failed', record: 'C-1059', counts: null, problem: 'Storage did not answer.' },
    });
    const [begun] = await inside(who, (tx) => tx.select().from(jobs).where(eq(jobs.id, copy)));
    expect(begun).toMatchObject({ status: 'waiting', stages: {} });
    const left = (await places(a.s, who, words)).join();
    expect(left).not.toContain(snapshot);
    expect(left).not.toContain(run);
    // A second request would begin where nobody knows any more what the first one was looking for
    await expect(p.privacy.look(who, { goal, record: 'C-1059', kind: 'erasure' })).rejects.toThrow('did not finish');
    const told = () =>
      inside(who, (tx) => tx.select().from(notifications).where(eq(notifications.userId, user))).then((all) =>
        all.map((n) => [n.kind, n.ref === request.id, n.overAt !== null]),
      );
    expect(await told()).toEqual([['erasure.failed', true, false]]);
    await p.privacy.again(who, request.id);
    expect(await p.ended(who, request.id)).toMatchObject({ state: 'done', problem: null, record: null });
    expect((await told()).sort()).toEqual([
      ['erasure.done', true, false],
      ['erasure.failed', true, true],
    ]);
  }, 180_000);
  it('takes those names and the rows under them, and counts what went before it stopped', async () => {
    expect((await p.privacy.page(who)).erasures).toMatchObject([{ name: 'ERA-001', counts: { rows: 2, tables: 2 } }]);
    await a.ready(who);
    expect(await places(a.s, who, words)).toEqual(['ledger_entries']);
    const [saved] = await inside(who, (tx) =>
      tx.select().from(settingVersions).where(eq(settingVersions.kind, 'map')).orderBy(settingVersions.number),
    );
    expect(saved?.note).toBe('Checked with [erased]');
    // One less, and “Birchalderr” is there twice, because somebody was corrected
    expect(await inside(who, (tx) => tx.$count(nameLinks))).toBe(calls.length);
  });
  it('knows the same name in the next copy', async () => {
    const upload = await send(a.s, who, 'Calls.csv', csv(CALLS, calls), 2);
    await looked(a.s, who, upload);
    await a.s.sources.replace(who, { id: source, upload });
    const page = await settled(a.s, who, source);
    expect(page).toMatchObject({ status: 'ok' });
    const copies = await inside(who, (tx) =>
      tx.select().from(snapshots).where(eq(snapshots.sourceId, source)).orderBy(snapshots.takenAt),
    );
    expect(copies.at(-1)?.rows).toBe(calls.length - 1);
  });
  it('can erase the next one, without the rows of a name that was given to somebody else', async () => {
    const { id, found } = await p.found(who, goal, 'C-1001');
    expect(found?.tables).toMatchObject([
      { name: 'Clients', rows: 1 },
      { name: 'Calls', rows: 1 },
    ]);
    await p.privacy.confirm(who, { id, typed: 'C-1001' });
    expect(await p.ended(who, id)).toMatchObject({ state: 'done', name: 'ERA-002' });
    expect(await places(a.s, who, ['C-1001', 'BIRCHALDER LTD'])).toEqual(['ledger_entries']);
    expect((await places(a.s, who, ['Birchalderr'])).join()).toContain('snapshots/');
    // What was confirmed stays in the list, whoever asks
    await inside(who, (tx) => tx.delete(recordRequests));
    expect((await p.privacy.page(who)).erasures.map((e) => e.name)).toEqual(['ERA-002', 'ERA-001']);
  });
});

describe('erasing by way of several questions', () => {
  let who: Workspace;
  let goals: { clients: string; again: string; contracts: string; groups: string };
  let table: { clients: string; contracts: string; tickets: string; calls: string };
  const n = (of: string, count: number) => `${of}-${String(count).padStart(2, '0')}`;
  const HEAD = {
    clients: ['Client ID', 'Billing Group', 'Company Name'],
    contracts: ['Contract', 'Client', 'Title'],
    tickets: ['Ticket', 'Contract', 'Agent', 'Client'],
    calls: ['Call', 'Firm'],
  };
  // C-01 shares its billing group with C-02 and its name with C-03, and K-01 and K-02 are its contracts
  const twelve = Array.from({ length: 12 }, (_, i) => i + 1);
  const people = twelve.map((i) => [n('C', i), n('G', Math.max(i, 2)), i === 3 ? 'Quillon Ltd' : `Firm ${i} Ltd`]);
  if (people[0]) people[0][2] = 'Quillon Ltd';
  // Another client, although the ID differs only by a zero
  people.push(['C-7', 'G-77', 'Marrowby Ltd']);
  const rows = {
    clients: people,
    contracts: [
      ...twelve.map((i) => [n('K', i), n('C', Math.max(1, i - 1)), `Line ${i}`]),
      ['K-20', 'NEW-055', 'Line 20'],
      ['K-21', 'NEW-066', 'Line 21'],
      // An ID that no client has, written like that of C-05
      ['K-22', 'c 05', 'Line 22'],
      ['K-23', 'C-12', 'Line 23'],
    ],
    tickets: [
      // Only its contract says that this one is about C-01
      [n('T', 1), n('K', 1), n('C', 2), ''],
      // C-01 is the number of who answered it, which an older map took for the client
      [n('T', 2), n('K', 5), n('C', 1), n('C', 4)],
      [n('T', 3), n('K', 2), n('C', 3), n('C', 1)],
      ...twelve.slice(3).map((i) => [n('T', i), n('K', i), n('C', 9), n('C', i - 1)]),
    ],
    calls: [['1', 'The Vexley line'], ...twelve.slice(1).map((i) => [String(i), `Line ${i}`])],
  };
  const map = (main: string, id: string, name: string, joins: Partial<Join>[]): DataMap => ({
    ...{ main, id, name, owner: null, start: null, term: null, money: null },
    ...{ outcome: { kind: 'date', column: id, at: null }, columns: [{ name: id, use: 'role' }] },
    joins: joins.map((j) => ({ table: '', by: 'id', column: '', main: id, date: null, single: false, on: true, ...j })),
  });
  const saved = (goal: string, map: DataMap) =>
    inside(who, (tx) => save(tx, who, goal, 'map', { body: { map, names: null }, note: 'Joined' }));
  const byAgent = () =>
    map(table.clients, 'Client ID', 'Company Name', [
      { table: table.contracts, column: 'Client' },
      { table: table.tickets, column: 'Agent' },
    ]);

  it('finds what belongs to it by way of its contracts, and nothing by what others have too', async () => {
    who = await somebody(a.s.t.db);
    const add = async (name: keyof typeof rows) => (await a.add(who, name, HEAD[name], rows[name])).table;
    table = {
      ...{ clients: await add('clients'), contracts: await add('contracts') },
      ...{ tickets: await add('tickets'), calls: await add('calls') },
    };
    const first = () => inside(who, (tx) => firstQuestion(tx, who));
    goals = { clients: await first(), again: await first(), contracts: await first(), groups: await first() };
    await saved(goals.clients, byAgent());
    const right = byAgent();
    for (const j of right.joins) if (j.table === table.tickets) j.column = 'Client';
    await saved(goals.clients, right);
    await saved(goals.again, map(table.clients, 'Client ID', 'Company Name', []));
    await saved(goals.groups, map(table.clients, 'Billing Group', 'Company Name', []));
    const called = { table: table.calls, by: 'name', column: 'Firm', main: 'Title' } as const;
    await saved(
      goals.contracts,
      map(table.contracts, 'Contract', 'Title', [{ table: table.tickets, column: 'Contract' }, called]),
    );
    const { orgId, workspaceId } = who;
    await inside(who, (tx) =>
      tx.insert(nameLinks).values({
        ...{ orgId, workspaceId, goalId: goals.contracts, mainId: table.contracts, tableId: table.calls },
        about: aboutOf({ main: table.contracts, id: 'Contract' }, called),
        ...{ name: 'The Vexley line', record: 'K-01', person: who.actor.id, since: 1 },
      }),
    );

    const twice = await p.found(who, goals.clients, 'Quillon Ltd');
    expect(twice).toMatchObject({ state: 'failed', problem: expect.stringContaining('C-01, C-03') });
    const { found } = await p.found(who, goals.clients, 'C-01');
    expect(found?.tables.map(({ name, rows, by }) => ({ name, rows, by: [...by].sort() }))).toEqual(
      expect.arrayContaining([
        { name: 'clients', rows: 1, by: ['Client ID'] },
        { name: 'contracts', rows: 2, by: ['Client'] },
        { name: 'tickets', rows: 2, by: ['Client', 'Contract'] },
        { name: 'calls', rows: 1, by: ['Firm'] },
      ]),
    );
    expect(found?.tables).toHaveLength(4);
  }, 180_000);

  it('goes on after a failure with what was confirmed, and forgets the names of the contracts too', async () => {
    const { id } = await p.found(who, goals.clients, 'C-01');
    failAt((of) => of === table.clients);
    await p.privacy.confirm(who, { id, typed: 'C-01' });
    expect(await p.ended(who, id)).toMatchObject({ state: 'failed' });
    await expect(p.privacy.look(who, { goal: goals.again, record: 'C-01', kind: 'erasure' })).rejects.toThrow(
      'did not finish',
    );
    // Nobody has read what this one would take
    await saved(goals.clients, byAgent());
    await p.privacy.again(who, id);
    expect(await p.ended(who, id)).toMatchObject({ state: 'done', counts: { rows: 6, tables: 4 } });
    expect(await places(a.s, who, ['K-01', 'K-02', 'T-01', 'T-03', 'Vexley'])).toEqual([]);
    expect(await inside(who, (tx) => tx.$count(nameLinks))).toBe(0);
    // Its number as somebody who answers tickets is not about the client
    const left = await places(a.s, who, ['C-01']);
    expect(left.filter((place) => !place.includes(table.tickets))).toEqual(['ledger_entries']);
    expect((await places(a.s, who, ['T-02'])).join()).toContain(table.tickets);
    for (const other of ['C-02', 'G-02', 'C-03'])
      expect((await places(a.s, who, [other])).join()).toContain('snapshots/');
  }, 180_000);
  /** As another system leaves it. Nobody is scored here, so none of these is known by a score. */
  async function sentBefore(id: string, { to = table.clients, by = 'Client ID', waits = false } = {}) {
    const { orgId, workspaceId } = who;
    const given = { [by]: id, 'Company Name': `Sent as ${id}` };
    await inside(who, async (tx) => {
      const detail = { table: to, column: by };
      await append(tx, who, { type: 'record.sent', text: 'One client was sent', ref: id, detail });
      if (waits)
        await tx
          .insert(recordChanges)
          .values({ orgId, workspaceId, tableId: to, key: by, times: {}, fresh: true, recordId: id, given });
    });
  }
  const waiting = async () =>
    (await inside(who, (tx) => tx.select({ id: recordChanges.recordId }).from(recordChanges))).map((r) => r.id);
  /** Stops at the list of parts of one table, and then goes on. */
  async function erasedInTwo(id: string, typed: string, at: string) {
    failAt((of) => of === at);
    await p.privacy.confirm(who, { id, typed });
    expect(await p.ended(who, id)).toMatchObject({ state: 'failed' });
    await p.privacy.again(who, id);
    expect(await p.ended(who, id)).toMatchObject({ state: 'done' });
  }
  it('names those that are like an ID that nobody uses, and goes no further', async () => {
    await sentBefore('C-08');
    const like = (id: string) => `exactly as written. This is like it: ${id}. Type the one you mean.`;
    expect((await p.found(who, goals.clients, 'C-008')).problem).toContain(like('C-08'));
    // A row of another table is about whoever has the ID, however it is written there
    expect((await p.found(who, goals.clients, 'c 05')).problem).toContain(like('C-05'));
    expect((await p.found(who, goals.clients, 'C-99')).problem).toContain('here has this as its ID');
  }, 180_000);
  it('asks nobody about what was sent as something else, or by a column that was the ID before', async () => {
    await sentBefore('C-008', { to: table.contracts });
    await sentBefore('c 08', { by: 'Billing Group', waits: true });
    const { state, alike } = await p.found(who, goals.clients, 'C-08');
    expect({ state, ids: alike.map((l) => l.id) }).toEqual({ state: 'ready', ids: ['C-08'] });
    await inside(who, (tx) => tx.delete(recordChanges));
  }, 180_000);
  it('takes both ways to write an ID once somebody has said that they are one, also when it begins again', async () => {
    await sentBefore('c 12', { waits: true });
    const looked = await p.found(who, goals.clients, 'c 12');
    expect(looked).toMatchObject({ state: 'choosing', found: null, record: 'c 12' });
    expect(looked.alike).toMatchObject([
      { id: 'c 12', name: 'Sent as c 12', places: [{ where: 'waiting' }, { where: 'sent' }], same: true },
      { id: 'C-12', name: 'Firm 12 Ltd', places: [{ where: 'copies' }], same: null },
    ]);
    // Nothing is chosen for anybody
    for (const [same, other] of [
      [[], []],
      [['C-12'], ['C-12']],
    ] as const)
      expect(await fault(p.privacy.choose(who, { id: looked.id, same: [...same], other: [...other] }))).toBe(
        'Say whose this ID is.',
      );
    await expect(p.privacy.confirm(who, { id: looked.id, typed: 'c 12' })).rejects.toThrow('Load the page again');
    await p.privacy.choose(who, { id: looked.id, same: ['C-12'], other: [] });
    const { id, found } = await p.ended(who, looked.id);
    expect(found).toMatchObject({ later: 1, joined: true });
    expect(found?.tables.find((t) => t.name === 'clients')).toMatchObject({ rows: 1 });
    await erasedInTwo(id, 'c 12', table.clients);
    expect(await waiting()).toEqual([]);
    expect(await places(a.s, who, ['c 12', 'C-12'])).toEqual(['ledger_entries']);
  }, 180_000);
  it('stops when an ID has come that nobody has decided about, and changes nothing', async () => {
    const first = await p.found(who, goals.clients, 'C-11');
    expect(first).toMatchObject({ state: 'ready', alike: [{ id: 'C-11', same: true }] });
    await sentBefore('c 11', { waits: true });
    await p.privacy.confirm(who, { id: first.id, typed: 'C-11' });
    expect(await p.ended(who, first.id)).toMatchObject({
      ...{ state: 'failed', record: null, found: null, alike: [], counts: null },
      problem: expect.stringMatching(/^Nothing was erased, because another ID like this one has come/),
    });
    expect((await places(a.s, who, ['C-11'])).join()).toContain('snapshots/');
    expect(await inside(who, (tx) => tx.$count(suppressedIds, eq(suppressedIds.requestId, first.id)))).toBe(0);
    await expect(p.privacy.again(who, first.id)).rejects.toThrow('not waiting to be started again');
    const { id } = await p.chosen(who, goals.clients, 'C-11', { other: ['c 11'] });
    await p.privacy.confirm(who, { id, typed: 'C-11' });
    expect(await p.ended(who, id)).toMatchObject({ state: 'done' });
    expect(await waiting()).toEqual(['c 11']);
    await inside(who, (tx) => tx.delete(recordChanges));
  }, 180_000);
  it('never takes or shows somebody else whose ID differs only in how it is written', async () => {
    const both = await p.chosen(who, goals.clients, 'C-07', { same: ['C-7'], kind: 'export' });
    expect(JSON.stringify(await p.held(who, both.id))).toContain('Marrowby');
    const one = await p.chosen(who, goals.clients, 'C-07', { other: ['C-7'], kind: 'export' });
    const held = await p.held(who, one.id);
    expect(held.tables).toContainEqual({ table: 'clients', rows: [expect.objectContaining({ 'Client ID': 'C-07' })] });
    expect(JSON.stringify(held)).not.toContain('Marrowby');
    for (const { id } of [both, one]) await p.privacy.close(who, id);

    const { id, found } = await p.chosen(who, goals.clients, 'C-07', { other: ['C-7'] });
    expect(found?.tables.find((t) => t.name === 'clients')).toMatchObject({ rows: 1 });
    await erasedInTwo(id, 'C-07', table.clients);
    expect((await places(a.s, who, ['Marrowby'])).join()).toContain('snapshots/');
    expect(await places(a.s, who, ['C-07'])).toEqual(['ledger_entries']);
    // Whoever was erased is no longer one that somebody could mean
    expect((await p.found(who, goals.clients, 'C-07')).problem).toContain('like it: C-7.');
    expect(await p.found(who, goals.clients, 'C-7')).toMatchObject({ state: 'ready', found: { name: 'Marrowby Ltd' } });
  }, 180_000);
  it('finds the rows of one that only another system has sent, however other tables write the ID', async () => {
    const { orgId, workspaceId } = who;
    const given = { 'Client ID': 'new 55', 'Company Name': 'Quillfern Ltd' };
    const row = { orgId, workspaceId, tableId: table.clients, key: 'Client ID', times: {}, fresh: true };
    await inside(who, (tx) => tx.insert(recordChanges).values({ ...row, recordId: 'new 55', given }));
    const { id, record, found } = await p.found(who, goals.clients, 'Quillfern Ltd');
    expect(record).toBe('new 55');
    expect(found).toMatchObject({ name: 'Quillfern Ltd', tables: [{ name: 'contracts', rows: 1 }], later: 1 });
    await p.privacy.confirm(who, { id, typed: 'new 55' });
    expect(await p.ended(who, id)).toMatchObject({ state: 'done', counts: { rows: 1 } });
    expect(await places(a.s, who, ['new 55', 'NEW-055', 'Quillfern'])).toEqual(['ledger_entries']);
  }, 180_000);
  it('still finds the rows of other tables when it begins again and nothing waits any more', async () => {
    await sentBefore('new 66', { waits: true });
    const { id, found } = await p.found(who, goals.clients, 'new 66');
    expect(found).toMatchObject({ joined: true, tables: [{ name: 'contracts', rows: 1 }] });
    await erasedInTwo(id, 'new 66', table.contracts);
    expect(await places(a.s, who, ['new 66', 'NEW-066', 'Line 21'])).toEqual(['ledger_entries']);
  }, 180_000);
});

describe('what others have answered', () => {
  it('goes by the number of the company however it is written, and by the ID that HubSpot has', async () => {
    const who = await somebody(a.s.t.db);
    const goal = await inside(who, (tx) => firstQuestion(tx, who));
    const { orgId, workspaceId } = who;
    const call = { orgId, workspaceId, portalId: 20270040, goalId: goal, record: 'companies' } as const;
    await inside(who, async (tx) => {
      const answers = ['01234567', '07654321'].map((number) => ({
        ...{ orgId, workspaceId, number, answer: { found: false } as never, againAt: new Date() },
      }));
      await tx.insert(companyAnswers).values(answers);
      await tx.insert(hubspotCalls).values([
        { ...call, callbackId: 'one', objectId: '301' },
        { ...call, callbackId: 'two', recordId: '301' },
        { ...call, callbackId: 'three', objectId: '302' },
      ]);
    });
    const ids = new Map([[goal, ['301']]]);
    const none = { joined: true, gone: [], notes: [], later: [], name: null, owners: new Map(), rows: new Map() };
    const record = { ...none, ids, main: '', id: '', record: '301', words: ['301'], identifying: new Set<string>() };
    await p.keeper.withTenant(who, (tx) => eraseKept(tx, record));
    await inside(who, (tx) => eraseRest(tx, 'none', { ...record, companies: ['1234567'], tables: new Map() }));
    expect((await inside(who, (tx) => tx.select().from(companyAnswers))).map((c) => c.number)).toEqual(['07654321']);
    expect((await inside(who, (tx) => tx.select().from(hubspotCalls))).map((c) => c.callbackId)).toEqual(['three']);
  });
});

describe('a night of clearing', () => {
  const cleared = async (who: Workspace, at: Date) => {
    now = at;
    const id = await inside(who, (tx) => enqueue(tx, who, { kind: 'clear' }));
    const last = async () => (await inside(who, (tx) => tx.select().from(jobs).where(eq(jobs.id, id))))[0];
    await expect.poll(async () => (await last())?.status, { timeout: 60_000 }).toMatch(/done|failed/);
    expect(await last()).toMatchObject({ status: 'done' });
    return (await last())?.result;
  };
  const later = (days: number) => new Date(Date.now() + days * 86_400_000);

  it('keeps the last run of a day after a month, and the newest of all for good', async () => {
    const { who, last } = await twoRuns(a.s.t.db);
    expect(await cleared(who, later(1))).toMatchObject({ runs: 0 });
    expect(await inside(who, (tx) => tx.$count(runs))).toBe(2);
    await a.s.t.asAdmin((admin) => admin`update churngrid.runs set day = '2026-12-28' where org_id = ${who.orgId}`);
    expect(await cleared(who, later(31))).toMatchObject({ runs: 1 });
    expect((await inside(who, (tx) => tx.select({ id: runs.id }).from(runs))).map((r) => r.id)).toEqual([last]);
    expect(await inside(who, (tx) => tx.$count(scores))).toBe(5);
    expect(await cleared(who, later(800))).toMatchObject({ runs: 0 });
  });
  it('drops what another system sent once nothing more came for as long as single scores are kept', async () => {
    const { who, goal } = await a.newcomer();
    const other = await somebody(a.s.t.db);
    const { orgId, workspaceId } = who;
    const { table } = await a.add(who, 'Clients', COLUMNS, clients);
    const { table: theirs } = await a.add(other, 'Clients', COLUMNS, clients);
    await a.maps.suggest(who, { goal });
    await a.ready(who);
    await a.maps.save(who, { goal, note: 'First data map' });
    await a.ready(who);
    const row = {
      orgId,
      workspaceId,
      tableId: table,
      key: 'Client ID',
      fresh: true,
      given: { Seats: 1 },
      times: { Seats: 1 },
    };
    const sent = [
      { ...row, recordId: 'NEW-1', at: later(-31) },
      { ...row, recordId: 'NEW-2', at: later(-29) },
    ];
    await inside(who, (tx) => tx.insert(recordChanges).values(sent));
    await inside(other, (tx) =>
      tx.insert(recordChanges).values({
        ...row,
        ...{ orgId: other.orgId, workspaceId: other.workspaceId, tableId: theirs, recordId: 'NEW-3', at: later(-31) },
      }),
    );
    const matched = () => inside(who, (tx) => tx.$count(jobs, eq(jobs.kind, 'match')));
    const before = await matched();
    expect(await cleared(who, new Date())).toMatchObject({ sent: 0 });
    expect(await matched()).toBe(before);
    await p.privacy.keepFor(who, { seen: STANDARD, ...STANDARD, singleDays: 30 });
    expect(await cleared(who, new Date())).toMatchObject({ sent: 1 });
    // Everyone is scored again without it, which begins with this
    expect(await matched()).toBe(before + 1);
    const of = (whose: Workspace) =>
      inside(whose, (tx) => tx.select({ id: recordChanges.recordId }).from(recordChanges));
    expect([await of(who), await of(other)]).toEqual([[{ id: 'NEW-2' }], [{ id: 'NEW-3' }]]);
    const [entry] = await inside(who, (tx) => read(tx));
    expect(entry?.text).toBe('Cleared what is older than its time: 1 record from another system');
  });
  it('ends old copies and their files, but not what the newest is made of', async () => {
    const who = await somebody(a.s.t.db);
    const { source, table } = await a.add(who, 'Clients', COLUMNS, clients);
    // One row less, so that most of its parts stay where they are
    const fewer = await send(a.s, who, 'Clients.csv', csv(COLUMNS, clients.slice(1)), 2);
    await looked(a.s, who, fewer);
    await a.s.sources.replace(who, { id: source, upload: fewer });
    await settled(a.s, who, source);
    const of = () => inside(who, (tx) => tx.select().from(snapshots).orderBy(snapshots.takenAt));
    const newest = (await of()).at(-1);
    expect(await cleared(who, later(800))).toMatchObject({ copies: 1 });
    expect(await of()).toEqual([newest]);
    const place = await a.s.sources.one(who, source);
    expect(place.tables.find((t) => t.id === table)?.rows).toBe(clients.length - 1);
    expect((await places(a.s, who, ['C-1000'])).join()).not.toContain('snapshots/');
    expect((await places(a.s, who, ['C-1001'])).join()).toContain('snapshots/');
  });
  it('shortens the audit trail, which can still be checked, but not one that does not fit', async () => {
    const who = await somebody(a.s.t.db);
    const aged = () => ageTrail(a.s.t, who.workspaceId, 2700);
    const texts = async () => (await inside(who, (tx) => read(tx))).map((e) => e.text);
    for (let i = 0; i < 3; i++)
      await inside(who, (tx) => append(tx, who, { type: 'bands.saved', text: `High risk now starts at ${i}%` }));
    await aged();
    expect(await cleared(who, new Date())).toMatchObject({ entries: 2 });
    expect(await inside(who, check)).toMatchObject({ ok: true, entries: 2 });
    const [first] = await inside(who, (tx) => tx.select().from(ledgerEntries).orderBy(ledgerEntries.seq));
    expect(first).toMatchObject({ seq: 3 });
    expect((await texts())[0]).toBe('Cleared what is older than its time: 2 audit entries');

    await aged();
    // As somebody could who has the database and not the key
    await a.s.t.asAdmin(
      (admin) =>
        admin`update churngrid.ledger_starts set signature = ${Buffer.alloc(32)} where chain = ${who.workspaceId}`,
    );
    expect(await cleared(who, new Date())).toMatchObject({ entries: 0 });
    expect((await texts())[0]).toBe(
      'The audit trail was not shortened, because its beginning was not cut by ChurnGrid',
    );
    await a.s.t.asAdmin(
      (admin) => admin`update churngrid.ledger_entries set text = 'x' where chain = ${who.workspaceId} and seq = 3`,
    );
    expect(await cleared(who, new Date())).toMatchObject({ entries: 0 });
    expect(await texts()).toHaveLength(4);
    expect((await texts())[0]).toBe('The audit trail was not shortened, because entry 3 does not fit');
  });
  it('says every day that a live version should have been replaced', async () => {
    const { who } = await twoRuns(a.s.t.db);
    const user = await makeMember(a.s.t, who.orgId, 'admin');
    await a.s.t.asAdmin(
      (admin) => admin`update churngrid.model_versions set replace_by = now() where org_id = ${who.orgId}`,
    );
    const told = async () =>
      (await inside(who, (tx) => tx.select().from(notifications).where(eq(notifications.userId, user)))).map((n) => [
        n.kind,
        n.overAt !== null,
      ]);
    await cleared(who, later(1));
    expect(await told()).toEqual([['model.overdue', false]]);
    await cleared(who, later(2));
    expect((await told()).sort()).toEqual([
      ['model.overdue', false],
      ['model.overdue', true],
    ]);
    await inside(who, (tx) => tx.update(modelVersions).set({ stage: 'retired' }));
    await cleared(who, later(3));
    expect(await told()).toHaveLength(2);
  });
  it('goes to every workspace once a day, and takes the times that were set for it', async () => {
    const who = await somebody(a.s.t.db);
    now = new Date();
    const day = new Date(now.toISOString().slice(0, 10).concat('T04:00:00Z'));
    const waiting = () => inside(who, (tx) => tx.$count(jobs, eq(jobs.kind, 'clear')));
    await clearDue(a.s.parts, new Date(day.getTime() - 4 * 3_600_000));
    expect(await waiting()).toBe(0);
    await Promise.all([clearDue(a.s.parts, day), clearDue(a.s.parts, day)]);
    expect(await waiting()).toBe(1);
    expect((await p.privacy.page(who)).rules).toEqual(STANDARD);
    const errors = p.privacy.keepFor(who, { seen: STANDARD, ...STANDARD, runMonths: 2, singleDays: 1096 });
    await expect(errors).rejects.toMatchObject({
      errors: [
        { field: 'singleDays', message: 'Enter a whole number of days from 30 to 1,095.' },
        { field: 'runMonths', message: 'Enter a whole number of months from 3 to 84.' },
      ],
    });
    await p.privacy.keepFor(who, { seen: STANDARD, ...STANDARD, runMonths: 6 });
    expect((await p.privacy.page(who)).rules.runMonths).toBe(6);
    const [row] = await inside(who, (tx) => tx.select().from(privacyRules));
    expect(row?.runMonths).toBe(6);
  });
  it('saves no times over those of somebody else', async () => {
    const who = await somebody(a.s.t.db);
    const save = (seen: Rules, change: Partial<Rules>) => p.privacy.keepFor(who, { seen, ...seen, ...change });
    const rules = async () => (await p.privacy.page(who)).rules;
    const late = 'Somebody else saved this while you were changing it.';
    // At the same moment, while the workspace has no row of its own yet
    const ends = await Promise.allSettled([save(STANDARD, { copyMonths: 36 }), save(STANDARD, { copyMonths: 48 })]);
    expect(ends.map((e) => e.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    expect(ends.find((e) => e.status === 'rejected')?.reason.message).toMatch(late);
    const first = await rules();
    expect(first).toEqual({ ...STANDARD, copyMonths: ends[0].status === 'fulfilled' ? 36 : 48 });
    // And one after the other, both from the same page
    await save(first, { copyMonths: 60 });
    await expect(save(first, { runMonths: 12 })).rejects.toThrow(late);
    expect(await rules()).toEqual({ ...first, copyMonths: 60 });
    const entries = (await inside(who, (tx) => read(tx))).filter((e) => e.text === 'Changed how long data is kept');
    expect(entries).toHaveLength(2);
  });
  it('leaves the times alone that somebody saves while it clears', async () => {
    const who = await somebody(a.s.t.db);
    const after = { ...STANDARD, copyMonths: 36 };
    await Promise.all([cleared(who, new Date()), p.privacy.keepFor(who, { seen: STANDARD, ...after })]);
    const [row] = await inside(who, (tx) => tx.select().from(privacyRules));
    expect(row).toMatchObject({ ...after, done: dayOf(now) });
  });
});

it('shows nothing of one workspace in another', async () => {
  const { who } = await twoRuns(a.s.t.db);
  const [one, other] = [await a.newcomer(), await a.newcomer()];
  const { id } = await p.privacy.look(one.who, { goal: one.goal, record: 'C-1', kind: 'erasure' });
  await p.ended(one.who, id);
  await expect(p.privacy.request(other.who, id)).rejects.toThrow('no longer here');
  await expect(p.privacy.confirm(other.who, { id, typed: 'C-1' })).rejects.toThrow('no longer here');
  await expect(p.privacy.look(other.who, { goal: one.goal, record: 'C-1', kind: 'export' })).rejects.toThrow();
  // Not even with the keeper's own rights
  const gone = await p.keeper.withTenant(other.who, (tx) => tx.delete(runs));
  expect(gone.count).toBe(0);
  expect(await inside(who, (tx) => tx.$count(runs))).toBe(2);
});
