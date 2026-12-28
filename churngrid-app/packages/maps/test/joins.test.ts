/** Which tables are joined and how, with the real reader. */
import { sql } from '@churngrid/db';
import { sampleFirm } from '@churngrid/testing/sample';
import { makeWorkbook } from '@churngrid/testing/workbook';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fault, looked, send, settled } from '../../sources/test/start.ts';
import { COLUMNS, calls, clients, csv, startMaps } from './start.ts';

let a: Awaited<ReturnType<typeof startMaps>>;
beforeAll(async () => {
  a = await startMaps();
});
afterAll(() => a?.stop());

it('suggests the whole map of the sample firm, with a join for every table', async () => {
  const { who, goal } = await a.newcomer();
  const { tables: firm } = sampleFirm(new Date('2026-12-24'));
  const sheets = [firm.crm, firm.invoices, firm.tickets, firm.survey];
  // Every client, and some of the rows about them
  const some = (rows: unknown[][]) => rows.filter((_, i) => rows.length < 1000 || i % 10 === 0) as typeof firm.crm.rows;
  const book = makeWorkbook(sheets.map(({ name, head, rows }) => ({ name, rows: [head, ...some(rows)] })));
  const { tables } = await a.addFile(who, 'Firm', 'firm.xlsx', book);
  const [crm, invoices, tickets, survey] = tables.map((x) => x.id);
  expect(await a.maps.page(who)).toMatchObject({ map: null, version: null, draft: null, working: null });
  await a.maps.suggest(who, { goal });
  const page = await a.ready(who);
  expect(page.map).toMatchObject({
    main: crm,
    id: 'Client ID',
    name: 'Company Name',
    start: 'Client Since',
    money: 'Monthly Fee',
    outcome: { kind: 'date', column: 'Leaving Date' },
  });
  const joins = Object.fromEntries(page.map.joins.map((j) => [j.table, j]));
  expect(joins[invoices ?? '']).toMatchObject({ by: 'id', column: 'Account', main: 'Accounts Ref' });
  expect(joins[tickets ?? '']).toMatchObject({
    by: 'id',
    column: 'Client ID',
    main: 'Client ID',
    date: 'Opened',
  });
  expect(joins[survey ?? '']).toMatchObject({
    by: 'name',
    column: 'Company',
    main: 'Company Name',
    date: 'Sent',
  });
  expect(page.problems).toEqual({});
  const byName = page.joins[survey ?? '']?.counted;
  // Nothing by name counts before a person has said so (T-22)
  expect(byName).toMatchObject({ found: 0, names: { yes: 0 } });
  expect(byName?.names?.wait).toBeGreaterThan(10);
  // Most invoices, and only because their references were tidied
  const billed = page.joins[invoices ?? '']?.counted;
  expect((billed?.found ?? 0) / (billed?.rows ?? 1)).toBeGreaterThan(0.9);
  expect(page.draft?.person).toBe(who.actor.id);
  // It can be saved as it is
  expect(await a.maps.save(who, { goal, note: 'First data map' })).toEqual({ number: 1 });
});

describe('matching by ID', () => {
  it('uses the ID that both tables have, and refuses to save a join that hardly fits', async () => {
    const { who, goal } = await a.newcomer();
    const bills = Array.from({ length: 80 }, (_, n) => [`INV${n}`, `acc-0${500 + (n % 60)}`, '2025-01-04', `Z${n}`]);
    const [, { table }] = await Promise.all([
      a.add(who, 'Clients', COLUMNS, clients),
      a.add(who, 'Bills', ['Bill No', 'Account', 'Issued on', 'Batch code'], bills),
    ]);
    await a.maps.suggest(who, { goal });
    const page = await a.ready(who);
    expect(page.map.joins).toEqual([
      { table, by: 'id', column: 'Account', main: 'Accounts Ref', date: 'Issued on', single: false, on: true },
    ]);
    expect(page.joins[table]?.counted).toMatchObject({ rows: 80, found: 80, tidied: 80, shared: 0 });
    await a.maps.change(who, { goal, change: { set: 'join-column', table, column: 'Batch code' } });
    // Until it is counted, nobody can say whether it is any good
    const bad = await a.ready(who);
    expect(bad.problems[table]).toMatch('Fewer than 5% of rows in “Bills” find their client.');
    expect(await fault(a.maps.save(who, { goal, note: 'First' }))).toMatch('This cannot be saved yet.');
    await a.maps.change(who, { goal, change: { set: 'join-on', table, on: false } });
    expect(await a.maps.save(who, { goal, note: 'First' })).toEqual({ number: 1 });
  });

  it('leaves no draft behind when a table cannot be joined', async () => {
    const { who, goal } = await a.newcomer();
    await a.add(who, 'Clients', COLUMNS, clients);
    await a.maps.suggest(who, { goal });
    await a.ready(who);
    await a.maps.save(who, { goal, note: 'First data map' });
    const { table, source } = await a.add(
      who,
      'Weather',
      ['Day', 'Town'],
      [
        ['2025-01-01', 'Leeds'],
        ['2025-01-02', 'York'],
      ],
    );
    await a.maps.join(who, { goal, table });
    const page = await a.ready(who);
    expect(page).toMatchObject({ refused: [table], draft: null, map: { joins: [] } });
    // With a new copy somebody may well try again
    const upload = await send(a.s, who, 'Weather.csv', csv(['Day', 'Town'], [['2025-01-03', 'Hull']]));
    await looked(a.s, who, upload);
    await a.s.sources.replace(who, { id: source, upload });
    await settled(a.s, who, source);
    expect((await a.ready(who)).refused).toEqual([]);
  });

  it('goes on with the tables of today when a column that was mapped has gone', async () => {
    const { who, goal } = await a.newcomer();
    const { source } = await a.add(
      who,
      'Clients',
      [...COLUMNS, 'Plan'],
      clients.map((c, n) => [...c, n % 2 ? 'Gold' : 'Blue']),
    );
    await a.maps.suggest(who, { goal });
    await a.ready(who);
    await a.maps.save(who, { goal, note: 'First data map' });
    const without = COLUMNS.filter((c) => c !== 'Monthly Fee');
    const upload = await send(
      a.s,
      who,
      'Clients.csv',
      csv(
        without,
        clients.map((c) => c.filter((_, i) => i !== 4)),
      ),
    );
    await looked(a.s, who, upload);
    await a.s.sources.replace(who, { id: source, upload });
    const page = await settled(a.s, who, source);
    expect(page.status).toBe('changed');
    await a.s.sources.settle(who, {
      id: source,
      change: page.change?.id ?? '',
      tables: (page.change?.tables ?? []).map((t) => ({
        id: t.id,
        missing: t.missing.map((m) => ({ name: m.name, now: null })),
        retyped: [],
        add: [],
      })),
    });
    expect((await settled(a.s, who, source)).status).toBe('ok');
    const now = await a.ready(who);
    expect(now).toMatchObject({ draft: null, map: { money: null } });
    expect(now.changed.map((c) => c.setting)).toEqual(['Amount each month', 'Column: Monthly Fee', 'Column: Plan']);
    expect(await a.maps.save(who, { goal, note: 'Without the fee' })).toEqual({ number: 2 });
    expect(await fault(a.maps.restore(who, { goal, number: 1 }))).toBe(
      'This version needs “Monthly Fee” in “Clients”, “Plan” in “Clients”, which are no longer here.',
    );
  });
});

it('keeps no counts and no names of a draft that was thrown away', async () => {
  const { who, goal } = await a.newcomer();
  await Promise.all([
    a.add(who, 'Clients', COLUMNS, clients),
    a.add(who, 'Calls', ['Called on', 'Company', 'Kind'], calls),
  ]);
  await a.maps.suggest(who, { goal });
  await a.ready(who);
  await a.maps.discard(who, { goal });
  const left = () =>
    a.s.t.db.withTenant(who, async (tx) => (await tx.execute(sql`select 1 from churngrid.name_guesses`)).length);
  await expect.poll(left, { timeout: 10_000 }).toBe(0);
});
