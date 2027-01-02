import { randomBytes } from 'node:crypto';
import type { Fault } from '@churngrid/contract';
import { eq, schema, sql, type Tenant } from '@churngrid/db';
import { Outside } from '@churngrid/egress';
import { read } from '@churngrid/ledger';
import { enqueue, Worker } from '@churngrid/queue';
import {
  makeTenant,
  startCompaniesHouse,
  startDatabase,
  startGuard,
  startTogether,
  type TestDatabase,
} from '@churngrid/testing';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { LocalKey, Vault } from '@churngrid/vault';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { answersOf, companyFacts, Enrich, LOOKUPS, lookupState, lookups, lookupsDue, queueWork } from '../src/index.ts';

const tokens = makeTokenKeys();
let t: TestDatabase;
let guard: Awaited<ReturnType<typeof startGuard>>;
let house: Awaited<ReturnType<typeof startCompaniesHouse>>;
let parts: { db: TestDatabase['db']; vault: Vault; outside: Outside };
let enrich: Enrich;
let worker: Worker;
let harbour: Required<Tenant>;
let broken = false;
/** What the tables of each workspace hold. */
const written = new Map<string, string[]>();
beforeAll(async () => {
  [t, guard, house] = await startTogether([startDatabase(), startGuard(tokens.publicKey), startCompaniesHouse()]);
  guard.serve(house);
  const outside = new Outside({ guard: guard.address, tokens: new TokenMaker(tokens.privateKey), ca: house.ca });
  parts = { db: t.db, vault: new Vault(new LocalKey(randomBytes(32))), outside };
  enrich = new Enrich(parts);
  worker = new Worker({
    db: t.db,
    pollMs: 20,
    handlers: {
      [LOOKUPS]: lookups(
        parts,
        async (tenant) => {
          if (broken) throw new Error('The store does not answer');
          return written.get(tenant.workspaceId) ?? [];
        },
        async () => {},
      ),
    },
  }).start();
});
afterAll(async () => {
  await worker?.stop();
  await Promise.all([t?.stop(), guard?.stop(), house?.stop()]);
});
beforeEach(async () => {
  harbour = await makeTenant(t.db);
  broken = false;
  house.companies.clear();
  house.asked.length = 0;
  house.fault = undefined;
  house.allows = Number.POSITIVE_INFINITY;
});

const inside = <T>(work: Parameters<typeof t.db.withTenant<T>>[1], who = harbour) => t.db.withTenant(who, work);
const holds = (...numbers: string[]) => written.set(harbour.workspaceId, numbers);
const switchOn = (key = house.key) => enrich.setCompanies(harbour, { key });
const quiet = () =>
  expect
    .poll(async () => (await inside((tx) => lookupState(tx, 'companies')))?.asking, { timeout: 20_000 })
    .toBe(false);
const facts = () => inside(async (tx) => (await companyFacts(tx, written.get(harbour.workspaceId) ?? [])) ?? null);
const trail = async () => (await inside((tx) => read(tx))).map((e) => e.text);
const fault = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (e: Fault) => e.errors?.[0]?.message ?? e.message,
  );
/** As if whatever has to wait had waited. */
const waited = () =>
  t.asAdmin(async (admin) => {
    await admin`update churngrid.outside_services set rest_until = null where org_id = ${harbour.orgId}`;
    await admin`update churngrid.jobs set run_after = now() where status = 'waiting' and org_id = ${harbour.orgId}`;
  });
const settled = () =>
  expect
    .poll(
      () =>
        inside(
          async (tx) =>
            (await tx.select().from(schema.jobs)).filter(
              (j) => j.status === 'running' || (j.status === 'waiting' && j.runAfter <= new Date()),
            ).length,
        ),
      { timeout: 20_000 },
    )
    .toBe(0);

it('sends nothing before somebody has switched it on', async () => {
  holds('01234567');
  await inside((tx) => queueWork(tx, harbour, 'companies'));
  expect(await inside((tx) => tx.$count(schema.jobs))).toBe(0);
  expect([await facts(), await enrich.page(harbour), house.asked]).toEqual([null, { companies: null, jev: null }, []]);
});

it('asks by number and nothing else, once for each company, and gives the answer to every way it is written', async () => {
  holds('01234567', '1234567', 'SC 123456', 'Harbour Ltd', '', 'someone@harbour.example');
  house.companies.set('01234567', {
    created: '2019-05-01',
    accounts: [
      ['2023-12-31', '2024-09-30'],
      ['2024-12-31', '2025-11-02'],
    ],
    next: { due: '2026-09-30', overdue: true },
    more: true,
  });
  house.companies.set('SC123456', null);
  await switchOn();
  house.asked.length = 0;
  await quiet();
  expect(house.asked.map((a) => a.replace(/\?.*/, '')).sort()).toEqual([
    'GET /company/01234567',
    'GET /company/01234567/filing-history',
    'GET /company/SC123456',
  ]);
  const said = await facts();
  const one = {
    created: '2019-05-01',
    closed: null,
    from: '2024-10-01',
    until: null,
    late: [
      { from: '2025-10-01', until: '2025-11-02' },
      { from: '2026-10-01', until: null },
    ],
  };
  expect(said).toEqual(
    expect.arrayContaining([
      { number: '01234567', ...one },
      { number: '1234567', ...one },
      // Asked, and there is no such company
      { number: 'SC 123456', created: null, closed: null, from: null, until: null, late: [] },
    ]),
  );
  expect(said).toHaveLength(3);
  expect((await enrich.page(harbour)).companies).toMatchObject({ known: 2, left: 0, asking: false, problem: null });

  // Nothing is asked twice, nobody waits while there is nothing to ask, and nobody else sees any of it
  const mark = await inside((tx) => answersOf(tx, 'companies'));
  house.asked.length = 0;
  await inside((tx) => queueWork(tx, harbour, 'companies'));
  await quiet();
  expect(house.asked).toEqual([]);
  expect(await inside((tx) => answersOf(tx, 'companies'))).toBe(mark);
  const other = await makeTenant(t.db, 'Tidewell Payroll');
  expect(await enrich.page(other)).toEqual({ companies: null, jev: null });
});

it('keeps the key sealed, and tries it before it is kept', async () => {
  expect(await fault(switchOn('not a key'))).toContain('Paste the whole key');
  expect(await fault(switchOn('some-other-key-123'))).toContain('does not accept this key');
  house.fault = 0;
  expect(await fault(switchOn())).toContain('does not answer');
  house.fault = undefined;
  expect(await enrich.page(harbour)).toEqual({ companies: null, jev: null });
  await switchOn();
  await switchOn();
  expect(await trail()).toEqual(['Companies House key replaced', 'Companies House connected']);
  const everything = await t.asAdmin(async (admin) =>
    JSON.stringify([
      await admin`select * from churngrid.outside_services where org_id = ${harbour.orgId}`,
      await admin`select * from churngrid.ledger_entries where org_id = ${harbour.orgId}`,
      await admin`select * from churngrid.jobs where org_id = ${harbour.orgId}`,
    ]),
  );
  expect(everything).not.toContain(house.key);
  // The one before is gone
  expect(await inside((tx) => tx.$count(schema.sealedValues))).toBe(1);
});

it('stops when it has asked too much, keeps what it has, and goes on later', async () => {
  holds(...Array.from({ length: 30 }, (_, n) => String(5_000_000 + n)));
  await switchOn();
  await settled();
  await t.asAdmin((admin) => admin`delete from churngrid.company_answers where org_id = ${harbour.orgId}`);
  house.allows = 49;
  await waited();
  await inside((tx) => queueWork(tx, harbour, 'companies', true));
  await expect
    .poll(async () => (await enrich.page(harbour)).companies, { timeout: 20_000 })
    .toMatchObject({
      known: 24,
      left: 6,
      asking: true,
      problem: null,
    });
  await settled();
  const [next] = await inside((tx) => tx.select().from(schema.jobs).where(eq(schema.jobs.status, 'waiting')));
  expect((next?.runAfter.getTime() ?? 0) - Date.now()).toBeGreaterThan(290_000);
  // Whatever else asks for it meanwhile does not go before its time
  house.asked.length = 0;
  await inside((tx) => queueWork(tx, harbour, 'companies', true));
  await settled();
  expect(house.asked).toEqual([]);
  house.allows = Number.POSITIVE_INFINITY;
  await waited();
  await quiet();
  expect(house.asked).toHaveLength(12);
  expect(await facts()).toHaveLength(30);
});

it('says when the key is refused, and asks nothing more until there is another', async () => {
  holds('01234567', '01234568');
  house.fault = undefined;
  await switchOn();
  await quiet();
  await t.asAdmin((admin) => admin`delete from churngrid.company_answers where org_id = ${harbour.orgId}`);
  house.fault = 401;
  house.asked.length = 0;
  await inside((tx) => queueWork(tx, harbour, 'companies'));
  await expect.poll(async () => (await enrich.page(harbour)).companies?.problem, { timeout: 20_000 }).toBe('refused');
  await inside((tx) => queueWork(tx, harbour, 'companies'));
  await settled();
  expect(house.asked).toHaveLength(1);
  expect((await trail())[0]).toBe('Companies House refused the key');
  house.fault = undefined;
  await switchOn();
  await quiet();
  expect(await facts()).toHaveLength(2);
});

it('leaves facts unknown while nobody answers, and tries again', async () => {
  holds('01234567');
  await switchOn();
  await quiet();
  await t.asAdmin((admin) => admin`delete from churngrid.company_answers where org_id = ${harbour.orgId}`);
  house.fault = 503;
  await inside((tx) => queueWork(tx, harbour, 'companies'));
  await expect.poll(async () => (await enrich.page(harbour)).companies?.problem, { timeout: 20_000 }).toBe('away');
  expect(await facts()).toEqual([]);
  house.fault = undefined;
  await waited();
  await expect.poll(async () => (await facts())?.length, { timeout: 20_000 }).toBe(1);
  expect((await enrich.page(harbour)).companies?.problem).toBeNull();
});

it('goes past a company that nobody can answer about', async () => {
  holds('01234567', '01234568', '01234569');
  house.companies.set('01234567', 500);
  house.companies.set('01234568', 418);
  await switchOn();
  await expect
    .poll(async () => (await enrich.page(harbour)).companies, { timeout: 20_000 })
    .toMatchObject({
      known: 2,
      left: 1,
      problem: 'away',
      // Nobody has to wait for that one
      asking: false,
    });
  expect((await facts())?.map((f) => [f.number, f.created === null])).toEqual(
    expect.arrayContaining([
      ['01234568', true],
      ['01234569', false],
    ]),
  );
});

it('tells several companies that it cannot read from a service that nobody can read', async () => {
  const numbers = ['01234567', '01234568', '01234569', '01234570'];
  holds(...numbers);
  for (const number of numbers) house.companies.set(number, 418);
  await switchOn();
  await quiet();
  const now = async () => (await enrich.page(harbour)).companies;
  expect(await now()).toMatchObject({ known: 4, left: 0, problem: null });
  expect((await facts())?.map((f) => f.created)).toEqual([null, null, null, null]);
  await t.asAdmin((admin) => admin`delete from churngrid.company_answers where org_id = ${harbour.orgId}`);
  house.fault = 418;
  await waited();
  await inside((tx) => queueWork(tx, harbour, 'companies'));
  await expect.poll(now, { timeout: 20_000 }).toMatchObject({ known: 0, left: 4, problem: 'away' });
});

it('asks nothing twice when two jobs start together, and neither keeps the other waiting', async () => {
  await switchOn();
  await settled();
  holds(...Array.from({ length: 12 }, (_, n) => String(7_000_000 + n)));
  house.asked.length = 0;
  await inside(async (tx) => {
    await enqueue(tx, harbour, { kind: LOOKUPS });
    await enqueue(tx, harbour, { kind: LOOKUPS });
  });
  await quiet();
  expect(house.asked).toHaveLength(24);
  expect(await facts()).toHaveLength(12);
});

it('stops at once when it is given another key, and the other key does the rest', async () => {
  holds(...Array.from({ length: 30 }, (_, n) => String(8_000_000 + n)));
  await switchOn();
  await expect.poll(() => house.asked.length, { timeout: 20_000, interval: 2 }).toBeGreaterThan(6);
  await switchOn();
  await quiet();
  expect(await facts()).toHaveLength(30);
  // Two tries, two for each company, and what was thrown away with the old key
  expect(house.asked.length).toBeLessThan(2 + 60 + 2 * 21);
});

it('leaves no key behind when one person replaces it and another disconnects', async () => {
  // Which of them comes first is luck, so often enough for each order
  const firms = await Promise.all(Array.from({ length: 20 }, () => makeTenant(t.db)));
  const kept = await Promise.all(
    firms.map(async (firm) => {
      await enrich.setCompanies(firm, { key: house.key });
      const again = () => enrich.setCompanies(firm, { key: house.key });
      await Promise.all([again(), enrich.dropCompanies(firm), again()]);
      return inside(
        async (tx) => [await tx.$count(schema.outsideServices), await tx.$count(schema.sealedValues)],
        firm,
      );
    }),
  );
  expect(kept.filter(([services, keys]) => services !== keys)).toEqual([]);
});

it('says that there are new answers when a job stopped before it could', async () => {
  holds('01234567');
  await switchOn();
  await quiet();
  const mark = await inside((tx) => answersOf(tx, 'companies'));
  await t.asAdmin(
    (admin) => admin`update churngrid.outside_services set answered_at = null where org_id = ${harbour.orgId}`,
  );
  await inside((tx) => queueWork(tx, harbour, 'companies'));
  await quiet();
  expect(mark).not.toBeNull();
  expect(await inside((tx) => answersOf(tx, 'companies'))).not.toBeNull();
});

it('tries again later when something broke over here', async () => {
  holds('01234567');
  await switchOn();
  await quiet();
  broken = true;
  await inside((tx) => enqueue(tx, harbour, { kind: LOOKUPS, mostTries: 1 }));
  await expect
    .poll(
      () => inside(async (tx) => (await tx.select().from(schema.jobs)).filter((j) => j.runAfter > new Date()).length),
      { timeout: 20_000 },
    )
    .toBe(1);
  // Nobody has to wait for that
  expect((await enrich.page(harbour)).companies).toMatchObject({ problem: 'broken', asking: false });
  broken = false;
  await waited();
  await expect.poll(async () => (await enrich.page(harbour)).companies?.problem, { timeout: 20_000 }).toBeNull();
});

it('says that something broke over here after it had begun, too, and nobody waits for it', async () => {
  holds('01234567');
  await switchOn();
  await quiet();
  await t.asAdmin((admin) => admin`delete from churngrid.company_answers where org_id = ${harbour.orgId}`);
  await waited();
  vi.spyOn(parts.vault, 'open').mockRejectedValue(new Error('No key'));
  await inside((tx) => queueWork(tx, harbour, 'companies'));
  const now = async () => (await enrich.page(harbour)).companies;
  await expect.poll(now, { timeout: 20_000 }).toMatchObject({ problem: 'broken', asking: false, left: 1 });
  vi.restoreAllMocks();
  await waited();
  await expect.poll(now, { timeout: 20_000 }).toMatchObject({ problem: null, known: 1 });
});

it('asks again before an answer is 30 days old, and forgets it after that', async () => {
  holds('01234567', '01234568');
  await switchOn();
  await quiet();
  const older = (days: number) =>
    t.asAdmin(
      (admin) => admin`update churngrid.company_answers set asked_at = asked_at - make_interval(days => ${days}),
        again_at = again_at - make_interval(days => ${days}) where org_id = ${harbour.orgId}`,
    );
  house.asked.length = 0;
  await older(26);
  await lookupsDue(t.db, new AbortController().signal);
  await settled();
  expect(house.asked).toEqual([]);
  await older(2);
  await lookupsDue(t.db, new AbortController().signal);
  await expect.poll(() => house.asked.length, { timeout: 20_000 }).toBe(4);
  await quiet();
  // Not about one that is in no table any more, and that one is forgotten
  holds('01234567');
  house.asked.length = 0;
  await older(28);
  await lookupsDue(t.db, new AbortController().signal);
  await expect.poll(() => house.asked.length, { timeout: 20_000 }).toBe(2);
  await quiet();
  expect((await enrich.page(harbour)).companies?.known).toBe(1);
  await older(31);
  expect(await facts()).toEqual([]);
  house.fault = 503;
  await lookupsDue(t.db, new AbortController().signal);
  expect((await enrich.page(harbour)).companies?.known).toBe(0);
});

it('takes the key and the answers away when it is switched off, and uses nothing that comes back later', async () => {
  holds(...Array.from({ length: 25 }, (_, n) => String(6_000_000 + n)));
  await switchOn();
  await expect
    .poll(async () => (await enrich.page(harbour)).companies?.known, { timeout: 20_000, interval: 5 })
    .toBeGreaterThan(0);
  await enrich.dropCompanies(harbour);
  await settled();
  expect(await enrich.page(harbour)).toEqual({ companies: null, jev: null });
  expect(
    await inside(async (tx) => [await tx.$count(schema.companyAnswers), await tx.$count(schema.sealedValues)]),
  ).toEqual([0, 0]);
  expect((await trail())[0]).toBe('Companies House disconnected');
  house.asked.length = 0;
  await inside((tx) => queueWork(tx, harbour, 'companies'));
  await settled();
  expect(house.asked).toEqual([]);
  expect(await inside((tx) => tx.execute(sql`select 1 from ${schema.outsideServices}`))).toHaveLength(0);
});
