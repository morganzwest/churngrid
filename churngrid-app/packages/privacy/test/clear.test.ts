/** What a night of clearing leaves, and an erasure by way of names. No version is trained here, so nobody is scored. */
import { newId } from '@churngrid/contract';
import { eq, schema } from '@churngrid/db';
import { append, check, read } from '@churngrid/ledger';
import { CannotDo, enqueue } from '@churngrid/queue';
import { ageTrail, makeMember } from '@churngrid/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { COLUMNS, calls, clients, csv, startMaps } from '../../maps/test/start.ts';
import { twoRuns } from '../../scores/test/runs.ts';
import { looked, send, settled, somebody, type Workspace } from '../../sources/test/start.ts';
import { clearDue, STANDARD } from '../src/index.ts';
import { places } from './search.ts';
import { startPrivacy } from './start.ts';

const {
  jobs,
  ledgerEntries,
  nameLinks,
  notifications,
  privacyRules,
  recordRequests,
  runs,
  scores,
  settingVersions,
  snapshots,
} = schema;
let a: Awaited<ReturnType<typeof startMaps>>;
let p: ReturnType<typeof startPrivacy>;
let now = new Date();
beforeAll(async () => {
  a = await startMaps();
  // Nothing here asks the engine for anything
  const engined = { ...a.s.parts, engine: a.s.parts.reader, outside: {} as never };
  p = startPrivacy(a.s, engined, () => now);
});
afterAll(async () => {
  await p?.stop();
  await a?.stop();
});
const inside = <T>(who: Workspace, work: Parameters<typeof a.s.t.db.withTenant<T>>[1]) =>
  a.s.t.db.withTenant(who, work);
const CALLS = ['Call Date', 'Company', 'Line'];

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
  }, 60_000);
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

    const request = await p.found(who, goal, 'C-1059');
    expect(request.found).toMatchObject({
      name: 'Juniperfern Ltd',
      tables: [
        { name: 'Clients', rows: 1 },
        { name: 'Calls', rows: 1 },
      ],
      versions: [],
    });
    const write = a.s.store.write.bind(a.s.store);
    const spy = vi.spyOn(a.s.store, 'write').mockImplementation((to, item, ...more) => {
      if (item.kind !== 'manifest') return write(to, item, ...more);
      spy.mockRestore();
      throw new CannotDo('Storage did not answer.');
    });
    await p.privacy.confirm(who, { id: request.id, typed: 'C-1059' });
    expect(await p.ended(who, request.id)).toMatchObject({
      ...{ state: 'failed', record: 'C-1059', counts: null, problem: 'Storage did not answer.' },
    });
    const [begun] = await inside(who, (tx) => tx.select().from(jobs).where(eq(jobs.id, copy)));
    expect(begun).toMatchObject({ status: 'waiting', stages: {} });
    expect((await places(a.s, who, words)).join()).not.toContain(snapshot);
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
  }, 60_000);
  it('takes those names and the rows under them, and counts what went before it stopped', async () => {
    expect((await p.privacy.page(who)).erasures).toMatchObject([{ name: 'ERA-001', counts: { rows: 2, tables: 2 } }]);
    await a.ready(who);
    expect(await places(a.s, who, words)).toEqual(['ledger_entries']);
    const [saved] = await inside(who, (tx) =>
      tx.select().from(settingVersions).where(eq(settingVersions.kind, 'map')).orderBy(settingVersions.number),
    );
    expect(saved?.note).toBe('Checked with [erased]');
    expect(await inside(who, (tx) => tx.$count(nameLinks))).toBe(calls.length - 1);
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
    expect(await places(a.s, who, ['C-1000'])).toEqual([]);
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
    const errors = p.privacy.keepFor(who, { ...STANDARD, runMonths: 2, singleDays: 1096 });
    await expect(errors).rejects.toMatchObject({
      errors: [
        { field: 'singleDays', message: 'Between 30 and 1,095 days.' },
        { field: 'runMonths', message: 'Between 3 and 84 months.' },
      ],
    });
    await p.privacy.keepFor(who, { ...STANDARD, runMonths: 6 });
    expect((await p.privacy.page(who)).rules.runMonths).toBe(6);
    const [row] = await inside(who, (tx) => tx.select().from(privacyRules));
    expect(row?.runMonths).toBe(6);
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
