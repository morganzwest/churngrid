import { newId } from '@churngrid/contract';
import { eq, inArray, schema } from '@churngrid/db';
import { makeMember } from '@churngrid/testing';
import { allWork, Watching } from '@churngrid/watching';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { clients } from '../../models/test/clients.ts';
import { COUNT } from '../../scores/test/calls.ts';
import { startScores } from '../../scores/test/start.ts';
import { fault, somebody } from '../../sources/test/start.ts';
import { makeDue, namedInReports, namesInReports, Reports, reportWork } from '../src/index.ts';
import { dueMonth, firstOf, lastOf, monthsFrom } from '../src/months.ts';
import { ask, Refs } from '../src/work.ts';
import { readPdf } from './plain/read.ts';

const { jobs, ledgerEntries, notifications, reportSettings, watches } = schema;
let a: Awaited<ReturnType<typeof startScores>>;
let made: Awaited<ReturnType<typeof a.live>>;
let reports: Reports;
let watching: Watching;
/** People of the organisation, as the console lists them. */
let people: { id: string; name: string; email: string; active: boolean }[] = [];
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/London' });
const month = monthsFrom(today.slice(0, 7), -1);
beforeAll(async () => {
  a = await startScores((o) => ({ ...allWork(o), ...reportWork(o) }));
  reports = new Reports({ ...a.s.parts, people: async () => people });
  watching = new Watching(a.s.parts);
});
afterAll(() => a?.stop());
const inside = <T>(work: Parameters<typeof a.s.t.db.withTenant<T>>[1]) => a.s.t.db.withTenant(made.who, work);
async function ended() {
  await expect
    .poll(async () => (await reports.page(made.who, made.goal)).working, { timeout: 120_000, interval: 200 })
    .toBeNull();
  return reports.page(made.who, made.goal);
}
async function make() {
  await reports.make(made.who, { goal: made.goal, month });
  const { reports: all, problem } = await ended();
  expect(problem).toBeNull();
  return reports.report(made.who, all[0]?.id ?? '');
}

it('has no month before one was scored near its end', async () => {
  made = await a.live();
  await expect
    .poll(async () => (await watching.monitor(made.who, made.goal)).working, { timeout: 240_000, interval: 300 })
    .toBe(false);
  expect(await reports.page(made.who, made.goal)).toMatchObject({
    ...{ working: null, problem: null, live: 1, dated: true, next: null, reports: [] },
    ...{ months: [], settings: { auto: false, names: true } },
  });
  expect(await fault(reports.make(made.who, { goal: made.goal, month }))).toBeDefined();
});

it('has the figures of the pages that they come from, and counts who came and went', async () => {
  const { who } = made;
  const all = clients({ count: COUNT }).map((row) => ({
    ...{ id: String(row[0]), name: String(row[1]), began: String(row[4]), money: Number(row[5]) },
    left: row[6] === null ? null : String(row[6]),
  }));
  const [first, last] = [firstOf(month), lastOf(month)];
  const gone = all.filter((c) => c.left && c.left >= first && c.left <= last);
  expect(gone.length).toBeGreaterThan(1);
  // As if everybody had been scored at the end of last month, and once before it with the first who left among them
  const run = made.page.run;
  const at = new Date((run?.at.getTime() ?? 0) - 1000).toISOString();
  await a.s.t.asAdmin(async (admin) => {
    await admin`update churngrid.runs set day = ${last} where id = ${run?.id ?? ''}`;
    const id = newId('run');
    await admin`insert into churngrid.runs select (jsonb_populate_record(r, ${admin.json({
      ...{ id, day: lastOf(monthsFrom(month, -1)), high_records: 3, at },
    })})).* from churngrid.runs r where id = ${run?.id ?? ''}`;
    const [one] = await admin`select * from churngrid.scores where run_id = ${run?.id ?? ''} and rank = 1`;
    const { record_like: _, ...like } = one ?? {};
    await admin`insert into churngrid.scores ${admin({
      ...{ ...like, reasons: admin.json(like.reasons), run_id: id, record_id: gone[0]?.id ?? '', chance: 0.97, at },
    })}`;
  });
  expect((await reports.page(who, made.goal)).months[0]).toBe(month);
  const { data, ...report } = await make();
  expect(report).toMatchObject({ number: 1, month, version: 1, person: who.actor.id, changed: null });

  const sum = (some: { money: number }[]) => some.reduce((total, c) => total + c.money, 0);
  const on = (day: string) => all.filter((c) => c.began <= day && (c.left === null || c.left > day));
  const counted = (some: { money: number }[]) => ({ records: some.length, money: sum(some) });
  expect(data.flow).toEqual({
    before: counted(on(lastOf(monthsFrom(month, -1)))),
    after: counted(on(last)),
    joined: counted(all.filter((c) => c.began >= first && c.began <= last)),
    left: counted(gone),
  });
  const most = gone.toSorted((x, y) => y.money - x.money).slice(0, 10);
  expect(data.left.map((r) => r.money)).toEqual(most.map((c) => c.money));
  for (const r of data.left)
    expect(gone).toContainEqual(expect.objectContaining({ id: r.id, name: r.name, left: r.day }));
  expect(data.warned).toEqual({ scored: 1, marked: 1 });

  // The Overview, the list of clients, and the pages of the forecast and of monitoring
  expect(data.run).toEqual({
    ...{ day: last, version: 1, horizon: run?.horizon, records: run?.records },
    ...{ high: run?.high, value: run?.value, unvalued: run?.unvalued },
  });
  // Counted from the chance where high risk begins now, whatever that run had counted
  expect(data.earlier).toEqual({ day: lastOf(monthsFrom(month, -1)), high: 1 });
  const { rows } = await a.scores.clients(who, { search: '', sort: 'value', down: true, page: 0 });
  expect(data.top).toEqual(
    rows.slice(0, 10).map(({ id, name, owner, money, chance, value }) => ({ id, name, owner, money, chance, value })),
  );
  const forecast = (await watching.forecast(who, made.goal)).look.said;
  expect(data.forecast).toEqual({
    ...{ day: forecast?.day, version: 1, total: forecast?.result.total, large: null },
    months: forecast?.result.months.map(({ expected, low, high }) => ({ expected, low, high })),
  });
  expect([data.past, data.contact]).toEqual([null, null]);
  const [workspace] = await inside((tx) => tx.select().from(schema.workspaces));
  expect(data.workspace).toBe(workspace?.name);
  // Whoever is named in it can be found by that name, for as long as it is kept
  const [one] = data.left;
  expect(await namedInReports(a.s.parts, who, { goal: made.goal, name: one?.name ?? '' })).toEqual([one?.id]);
  expect(await namedInReports(a.s.parts, who, { goal: made.goal, name: 'Nobody Ltd' })).toEqual([]);
  expect(await namesInReports(a.s.parts, who, new Map([[made.goal, [one?.id ?? '']]]))).toEqual([one?.name]);

  const pdf = await readPdf(await reports.download(who, report.id));
  expect(pdf).toMatchObject({ pages: 2, loose: [] });
  expect(pdf.text).toContain(report.fingerprint.slice(0, 16));
  for (const { name } of [...data.top, ...data.left]) expect(pdf.text).toContain(name);
  const said = await inside((tx) =>
    tx
      .select({ type: ledgerEntries.type, text: ledgerEntries.text })
      .from(ledgerEntries)
      .where(inArray(ledgerEntries.type, ['report.made', 'report.downloaded']))
      .orderBy(ledgerEntries.seq),
  );
  expect(said.map((e) => e.text)).toEqual([
    expect.stringMatching(/^Asked for the /),
    expect.stringMatching(/^REP-001: .* report made$/),
    expect.stringMatching(/^REP-001: .* report downloaded as a PDF$/),
  ]);
});

it('tells whoever was chosen, and shows no names when they are off', async () => {
  const { who, goal } = made;
  const lee = await makeMember(a.s.t, who.orgId, 'viewer');
  people = [{ id: lee, name: 'Lee', email: 'lee@harbour.example', active: true }];
  await reports.tell(who, { goal, person: lee, told: true });
  expect(await fault(reports.tell(who, { goal, person: 'usr_nobody', told: true }))).toBeDefined();
  await reports.set(who, { goal, names: false });
  const { data, id } = await make();
  expect((await reports.page(who, made.goal)).people).toEqual([expect.objectContaining({ id: lee, told: true })]);
  expect([...data.top, ...data.left].every((r) => r.name === null)).toBe(true);
  expect((await readPdf(await reports.download(who, id))).text).not.toMatch(/Client \d+ Ltd/);
  const told = await inside((tx) => tx.select().from(notifications).where(eq(notifications.kind, 'report.ready')));
  expect(told.map((n) => [n.userId, n.ref])).toEqual([[lee, id]]);
});

it('says that contact works only once two months in a row say so', async () => {
  const all = {
    ...{ contacts: 60, left: 3, contacted: 0.05, similar: 0.2, before: 0.2, similar_before: 0.2 },
    ...{ difference: 0.15, low: 0.05, high: 0.25, answer: 'more_staying' },
  };
  const result = { all, kinds: [], money: 500, not_used: { early: 0 }, compared: [] };
  const looked = (day: string) =>
    inside(async (tx) => {
      const [like] = await tx.select().from(watches).where(eq(watches.look, 'forecast'));
      if (!like) throw new Error('Nothing was looked at');
      const set = { day, result };
      await tx
        .insert(watches)
        .values({ ...like, look: 'impact', ...set })
        .onConflictDoUpdate({ target: [watches.goalId, watches.look], set });
    });
  await looked(`${monthsFrom(month, 0)}-15`);
  expect((await make()).data.contact).toMatchObject({ answer: 'unconfirmed', contacted: null, difference: null });
  // Another look in the same month is not a second month
  await looked(`${monthsFrom(month, 0)}-20`);
  expect((await make()).data.contact).toMatchObject({ answer: 'unconfirmed' });
  await looked(`${monthsFrom(month, 1)}-02`);
  expect((await make()).data.contact).toMatchObject({ answer: 'more_staying', contacted: 0.05, money: 500 });
});

it('makes one on the 2nd of each month, once, and says so when it cannot', async () => {
  const { who, goal } = made;
  const next = monthsFrom(month, 1);
  const analyst = await makeMember(a.s.t, who.orgId, 'analyst');
  await reports.set(who, { goal, auto: true });
  const { settings, next: day, reports: before } = await reports.page(who, made.goal);
  expect(settings).toEqual({ auto: true, names: false });
  // Until the 2nd at 8 the next one is about the month that has just ended, and after that about this one
  const last = dueMonth(new Date());
  expect([monthsFrom(month, -1), month]).toContain(last);
  expect(day).toEqual({ month: monthsFrom(last, 1), day: `${monthsFrom(last, 2)}-02`, waits: false });
  await makeDue(a.s.t.db);
  expect((await ended()).reports).toHaveLength(before.length);
  // As if it had been on for longer
  await inside((tx) => tx.update(reportSettings).set({ done: monthsFrom(month, -1) }));
  const due = new Date(`${next}-03T12:00:00Z`);
  await Promise.all([makeDue(a.s.t.db, due), makeDue(a.s.t.db, due)]);
  const { reports: after } = await ended();
  expect(after).toHaveLength(before.length + 1);
  expect(after[0]).toMatchObject({ month, person: 'system' });
  // The newest copy is from before the end of the month after it, so that one waits, but only until the 10th
  const later = monthsFrom(month, 2);
  await makeDue(a.s.t.db, new Date(`${later}-03T12:00:00Z`));
  expect((await reports.page(who, made.goal)).working).toBeNull();
  await makeDue(a.s.t.db, new Date(`${later}-10T12:00:00Z`));
  expect((await ended()).problem).toMatchObject({ month: next });
  // Nobody was scored near the end of a month that is two years ahead
  await makeDue(a.s.t.db, new Date(`${monthsFrom(month, 24)}-10T12:00:00Z`));
  expect((await ended()).problem).toMatchObject({
    month: monthsFrom(month, 23),
    why: expect.stringMatching(/^Nobody was scored near the end of/),
  });
  const failed = await inside((tx) => tx.select().from(notifications).where(eq(notifications.kind, 'report.failed')));
  // Once, however often it fails before they have read it, and not whoever can do nothing about it
  expect(failed.map((n) => n.userId)).toEqual([analyst]);
});

it('can be stopped, and leaves nothing of an earlier try behind', async () => {
  const { who, goal } = made;
  const { reports: before } = await reports.page(who, made.goal);
  // One that waits for its next try, and has written its files in the first
  const id = await inside(async (tx) => {
    const job = await ask(tx, who, goal, month);
    const [row] = await tx
      .update(jobs)
      .set({ runAfter: new Date(Date.now() + 3_600_000) })
      .where(eq(jobs.id, job))
      .returning();
    return Refs.parse(row?.refs).report;
  });
  const file = { kind: 'report', report: id, file: 'report.json' } as const;
  await a.s.parts.store.write(who, file, Buffer.from('{}'));
  expect((await reports.page(who, made.goal)).working).toMatchObject({ month, stopping: false });
  // The clock waits for its turn as well
  await inside((tx) => tx.update(reportSettings).set({ done: monthsFrom(month, -1) }));
  await makeDue(a.s.t.db, new Date(`${monthsFrom(month, 1)}-03T12:00:00Z`));
  expect(await inside((tx) => tx.$count(jobs, eq(jobs.status, 'waiting')))).toBe(1);
  await reports.stop(who, { goal });
  expect(await reports.page(who, made.goal)).toMatchObject({
    working: null,
    problem: null,
    reports: { length: before.length },
  });
  await expect(a.s.parts.store.readAll(who, file)).rejects.toThrow();
  expect(await fault(reports.stop(who, { goal }))).toBeDefined();

  // Whoever lost the job to another worker that has finished it leaves that one alone
  const [newest] = before;
  const refs = { report: newest?.id ?? '', goal, month };
  const work = reportWork(a.s.parts as never).report;
  await inside(async (tx) => work?.stopped?.(tx, who, 'cancelled', null, refs));
  expect((await reports.report(who, refs.report)).id).toBe(refs.report);
});

it('is not shown once somebody has changed it, and never to another workspace', async () => {
  const [newest] = (await reports.page(made.who, made.goal)).reports;
  const id = newest?.id ?? '';
  const other = await somebody(a.s.t.db);
  await expect(reports.report(other, id)).rejects.toThrow('There is no such report here');
  await expect(reports.download(other, id)).rejects.toThrow('There is no such report here');
  await expect(
    inside((tx) =>
      tx
        .update(schema.reports)
        .set({ fingerprint: 'a'.repeat(64) })
        .where(eq(schema.reports.id, id)),
    ),
  ).rejects.toThrow();
  await a.s.t.asAdmin((admin) => admin`update churngrid.reports set fingerprint = ${'a'.repeat(64)} where id = ${id}`);
  await expect(reports.report(made.who, id)).rejects.toThrow('does not match its fingerprint');
});
