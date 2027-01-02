/** Who gets a weekly digest and what is kept of it (T9.8), with real rows in PostgreSQL and a made-up mailbox. */
import { type Actor, DAYS, newId, TIMES } from '@churngrid/contract';
import { eq, schema, sql } from '@churngrid/db';
import { read as trail } from '@churngrid/ledger';
import { firstQuestion } from '@churngrid/settings';
import { makeMember, makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Workspace } from '../src/digests.ts';
import { Digests, sendDigests, tidyDigests } from '../src/index.ts';
import type { Person } from '../src/people.ts';

const ADDRESS = 'https://churngrid.example';
const today = new Date().toISOString().slice(0, 10);
const [weekAgo = '', sixDaysAgo = ''] = [7, 6].map((n) =>
  new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10),
);
let t: TestDatabase;
let digests: Digests;
let harbour: Workspace;
let goal: string;
let version: string;
let box: { to: string; subject: string; text: string }[];
let [priya, tom] = ['', ''];
beforeAll(async () => {
  t = await startDatabase();
  digests = new Digests({ db: t.db, address: ADDRESS, people, mail: true });
});
afterAll(() => t?.stop());

/** Stands in for the part that knows people. */
const people = (tenant: Workspace): Promise<Person[]> =>
  t.asAdmin(
    (admin) => admin<Person[]>`
      select u.id, u.name, u.email, m.no_mail as "noMail", m.status = 'active' as active
        from churngrid.memberships m join churngrid.users u on u.id = m.user_id
       where m.org_id = ${tenant.orgId} order by u.name, u.id`,
  );
const member = async (name: string, org = harbour) => {
  const id = await makeMember(t, org.orgId, 'manager');
  await t.asAdmin((admin) => admin`update churngrid.users set name = ${name} where id = ${id}`);
  return id;
};
const as = (id: string, who = harbour): Workspace => ({
  ...who,
  actor: { kind: 'person', id, route: 'Console', address: null } satisfies Actor,
});
/** One record of a run: whose it is, its chance and its value. */
type Row = [id: string, owner: string | null, chance: number, value?: number];
/** `later` keeps the order of two runs, because a test does not wait for a week. */
async function scored(rows: Row[], { day = today, later = 0, who = harbour, question = goal, by = version } = {}) {
  const { orgId, workspaceId } = who;
  const at = new Date(Date.now() + later);
  const run = newId('run');
  const inside = { orgId, workspaceId, goalId: question };
  await t.db.withTenant(who, async (tx) => {
    await tx.insert(schema.runs).values({
      ...{ id: run, ...inside, versionId: by, at, why: 'hand', person: 'system', day, copied: day, horizon: 90 },
      ...{ high: 0.25, medium: 0.1, records: rows.length, highRecords: 0, mediumRecords: 0, unvalued: 0 },
      ...{ startingPoint: 0.1, windows: [90], results: { fingerprint: '', size: 0 }, tables: [] },
      facts: [
        { key: 'a', label: 'Calls', table: null, column: null, step: null, kind: 'number', unit: 'count' },
      ] as never,
    });
    await tx.insert(schema.scores).values(
      rows.map(([recordId, owner, chance, value], n) => ({
        ...{ ...inside, runId: run, at, recordId, name: `${recordId} Ltd`, owner, rank: n + 1, chance },
        ...{ value: value ?? null, newlyHigh: false, reasons: [[0, 2, 5]] as [number, number, number][] },
      })),
    );
  });
}
/** A question with a version that is live. */
async function question(who: Workspace, quality = 'good') {
  const inside = { orgId: who.orgId, workspaceId: who.workspaceId };
  return t.db.withTenant(who, async (tx) => {
    const goalId = await firstQuestion(tx, who);
    const [dataset, id] = [newId('dataset'), newId('modelVersion')];
    await tx.insert(schema.datasets).values({
      ...{ id: dataset, ...inside, goalId, questionNumber: 1, mapNumber: 1, recipeNumber: 1 },
      ...{ copies: {} as never, result: {} as never },
    });
    await tx.insert(schema.modelVersions).values({
      ...{ id, ...inside, goalId, datasetId: dataset, number: 1, note: '', person: 'system' },
      result: { methods: [{ quality }] },
    });
    return { goalId, version: id };
  });
}
beforeEach(async () => {
  harbour = await makeTenant(t.db);
  ({ goalId: goal, version } = await question(harbour));
  [priya, tom] = [await member('Priya Nair'), await member('Tom Reed')];
  box = [];
  // What an earlier test left waiting is not this one's
  await t.asAdmin((admin) => admin`delete from churngrid.digests`);
  await t.asAdmin((admin) => admin`delete from churngrid.digest_sends`);
});

const ROWS: Row[] = [
  ['Alder', 'Priya Nair', 0.5, 900],
  ['Birch', 'Tom Reed', 0.4, 800],
  ['Cedar', 'priya nair', 0.2, 700],
  ['Dove', 'Priya Nair', 0.05, 600],
  ['Elm', 'Old Hand', 0.6, 500],
  ['Fern', null, 0.7, 400],
];
const on = (more = {}) => digests.set(harbour, { goal, on: true, ...more });
/** As if its time had come, so long ago. */
const due = (ago = '1 minute') =>
  t.asAdmin((admin) => admin.unsafe(`update churngrid.digests set next_at = now() - interval '${ago}'`));
const send = (more: Partial<Parameters<typeof sendDigests>[0]> = {}) =>
  sendDigests({ db: t.db, address: ADDRESS, people, send: async (mail) => void box.push(mail), ...more });
const again = () =>
  t.asAdmin((admin) => admin`update churngrid.digest_sends set mail_at = now() where mail_at is not null`);
const mailTo = (id: string) => box.filter((m) => m.to.startsWith(id.toLowerCase()));
/** What the audit trail says about it. */
const said = async () =>
  (await t.db.withTenant(harbour, (tx) => trail(tx, {}, 50)))
    .filter((e) => e.type.startsWith('digest.'))
    .map((e) => e.text);
const sent = async () =>
  (await digests.page(harbour, goal)).sent.map(({ person, how, records }) => [person, how, records]);

describe('who gets one', () => {
  it('is each account manager with an account, and only about their own clients', async () => {
    await scored(ROWS);
    await on();
    await due();
    await send();
    expect(box).toHaveLength(2);
    const [mine, his] = [mailTo(priya)[0]?.text ?? '', mailTo(tom)[0]?.text ?? ''];
    // Both ways to write her name go to her, in one email. A low risk is not listed
    expect(mine).toContain('2 of your clients are at medium or high risk');
    expect(mine).toContain('Together they put £1,600 at risk');
    expect(mine).toMatch(/1\. Alder Ltd[\s\S]*2\. Cedar Ltd/);
    expect(mine).not.toMatch(/Birch|Dove|Elm|Fern|Tom/);
    expect(his).toMatch(/1\. Birch Ltd/);
    expect(his).not.toMatch(/Alder|Cedar|Dove|Elm|Fern|Priya/);
    const page = await digests.page(harbour, goal);
    expect(page.managers).toMatchObject([
      { manager: 'Old Hand', found: 1, how: 'nobody', person: null },
      { manager: 'priya nair', found: 1, how: 'name', person: priya },
      { manager: 'Priya Nair', found: 1, how: 'name', person: priya },
      { manager: 'Tom Reed', found: 1, how: 'name', person: tom },
    ]);
    expect([page.emails, page.all, page.waiting]).toEqual([2, 4, 1]);
    expect(page.next?.getTime()).toBeGreaterThan(Date.now());
    // Nothing goes out twice in one week
    await again();
    await send();
    expect(box).toHaveLength(2);
  });
  it('hears that nobody could test the version that made the scores (FR-183)', async () => {
    harbour = await makeTenant(t.db);
    ({ goalId: goal, version } = await question(harbour, 'too_few'));
    await member('Priya Nair');
    await scored(ROWS);
    await on();
    await due();
    await send();
    expect(box.map((m) => m.text.split('Version 1 is untested: ').length)).toEqual([2]);
  });
  it('is everybody once, also when two workers begin at the same moment', async () => {
    await scored(ROWS);
    await on();
    await due();
    await Promise.all([send(), send()]);
    expect(box).toHaveLength(2);
  });

  it('is nobody who was suspended a minute earlier, chosen instead of, or who stopped theirs', async () => {
    await scored(ROWS);
    await on();
    await due();
    // They are down for one, and the mail server is away
    const away = async () => Promise.reject(new Error('away'));
    await expect(send({ send: away })).rejects.toThrow('away');
    expect((await sent()).map(([, how]) => how)).toEqual(['waiting', 'waiting']);
    await t.asAdmin((admin) => admin`update churngrid.memberships set status = 'suspended' where user_id = ${priya}`);
    await digests.choose(harbour, { goal, manager: 'Tom Reed', person: 'none' });
    await again();
    await send();
    expect(box).toEqual([]);
    expect((await sent()).toSorted()).toEqual([
      ['Priya Nair', 'stopped', null],
      ['Tom Reed', 'stopped', null],
    ]);
    const missed = 'Weekly digest not sent: they should not get it any more';
    expect((await said()).filter((text) => text === missed)).toHaveLength(2);

    await digests.choose(harbour, { goal, manager: 'Tom Reed', person: null });
    await t.asAdmin((admin) => admin`update churngrid.memberships set no_mail = '{digest}' where user_id = ${tom}`);
    expect((await digests.page(harbour, goal)).managers.at(-1)).toMatchObject({ person: tom, stopped: true });
    await due();
    await send();
    expect(box).toEqual([]);
  });

  it('is whoever was chosen, and nobody again once they have left', async () => {
    await scored(ROWS);
    await digests.choose(harbour, { goal, manager: 'Old Hand', person: tom });
    await on();
    await due();
    await send();
    expect(mailTo(tom)).toHaveLength(1);
    expect(mailTo(tom)[0]?.text).toContain('2 of the clients of Old Hand and Tom Reed are');
    expect(mailTo(tom)[0]?.text).toMatch(/Birch[\s\S]*Elm/);
    await t.asAdmin((admin) => admin`delete from churngrid.memberships where user_id = ${tom}`);
    expect((await digests.page(harbour, goal)).managers).toMatchObject([
      { manager: 'Old Hand', how: 'away', person: null },
      { manager: 'Tom Reed', how: 'nobody' },
      ...[{}, {}],
    ]);
  });
  it('is the same person when the data writes the name in another way', async () => {
    await scored(ROWS);
    await digests.choose(harbour, { goal, manager: 'Priya Nair', person: 'none' });
    await scored([['Alder', 'PRIYA  NAIR', 0.5]], { later: 1000 });
    expect((await digests.page(harbour, goal)).managers).toMatchObject([{ manager: 'PRIYA  NAIR', how: 'off' }]);
    await Promise.all([priya, tom].map((person) => digests.choose(harbour, { goal, manager: 'PRIYA  NAIR', person })));
    expect((await digests.page(harbour, goal)).managers).toMatchObject([{ how: 'chosen' }]);
  });

  it('is never somebody of another organisation', async () => {
    const other = await makeTenant(t.db, 'Fernhill');
    const stranger = await member('Old Hand', other);
    await scored(ROWS);
    await expect(digests.choose(harbour, { goal, manager: 'Old Hand', person: stranger })).rejects.toThrow(
      'not active',
    );
    await expect(digests.page(other, goal)).rejects.toThrow('no such question');
    await expect(digests.preview(other, { goal, manager: 'Old Hand' })).rejects.toThrow('no such question');
    await on();
    await due();
    await send();
    expect(mailTo(stranger)).toEqual([]);
  });
});

describe('when it goes out', () => {
  it('says nothing when there is nobody to look at, unless somebody wants to hear that too', async () => {
    await scored([['Alder', 'Priya Nair', 0.05]]);
    await on();
    await due();
    await send();
    expect(box).toEqual([]);
    await on({ skip: false });
    await due();
    await send();
    expect(box.map((m) => m.subject)).toEqual(['No clients to look at this week']);
  });
  it('waits for the next week when it is more than a day late, or nobody was scored', async () => {
    await on();
    await due();
    await send();
    await scored(ROWS);
    await due('25 hours');
    await send();
    expect(box).toEqual([]);
    expect((await sent()).map(([, how]) => how)).toEqual(['late', 'late']);
    expect((await said()).filter((text) => text.startsWith('Weekly digest sent to nobody')).toSorted()).toEqual([
      'Weekly digest sent to nobody: it was more than a day late',
      'Weekly digest sent to nobody: nobody is scored yet',
    ]);
    expect((await digests.page(harbour, goal)).next?.getTime()).toBeGreaterThan(Date.now());
  });
  it('is not put off by a change of something else while it is due', async () => {
    await scored(ROWS);
    await on();
    await due();
    await digests.set(harbour, { goal, many: 3 });
    await send();
    expect(box).toHaveLength(2);
  });
  it('is not sent again on the same day when the time is changed after it', async () => {
    await scored(ROWS);
    await on();
    await due();
    await send();
    // Of every day and hour of a week, none is within half a day of it
    for (const [n, day] of DAYS.entries()) {
      await digests.set(harbour, { goal, day, time: TIMES[n % TIMES.length] });
      expect((await digests.page(harbour, goal)).next?.getTime()).toBeGreaterThan(Date.now() + 12 * 3_600_000 - 90_000);
    }
  });
  it('stops at once when it is switched off, also for whoever is still to get theirs', async () => {
    await scored(ROWS);
    await on();
    await due();
    await expect(send({ send: async () => Promise.reject(new Error('away')) })).rejects.toThrow('away');
    await digests.set(harbour, { goal, on: false });
    await again();
    await send();
    expect(box).toEqual([]);
    expect((await digests.page(harbour, goal)).next).toBeNull();
  });
  /** What a mail server says about hers, when it takes every other. */
  const refusing = (responseCode: number, code = 'EENVELOPE', command = 'RCPT TO') => ({
    send: async (mail: (typeof box)[number]) => {
      if (mail.to.startsWith(priya.toLowerCase()))
        throw Object.assign(new Error('not taken'), { code, command, responseCode });
      box.push(mail);
    },
  });
  it('goes on with the others when what is in one is not taken', async () => {
    await scored(ROWS);
    await on();
    await due();
    await send(refusing(554, 'EMESSAGE', 'DATA'));
    expect(mailTo(tom)).toHaveLength(1);
    expect((await sent()).map(([, how]) => how).toSorted()).toEqual(['refused', 'sent']);
  });
  it('goes on with the others when the connection ends at one, and says so', async () => {
    await scored(ROWS);
    await on();
    await due();
    const broken = async (mail: (typeof box)[number]) => {
      if (mail.to.startsWith(priya.toLowerCase())) throw Object.assign(new Error('no answer'), { code: 'ECONNECTION' });
      box.push(mail);
    };
    await expect(send({ send: broken })).rejects.toThrow('no answer');
    expect(mailTo(tom)).toHaveLength(1);
    expect((await sent()).map(([, how]) => how).toSorted()).toEqual(['sent', 'waiting']);
    await again();
    await send();
    expect(mailTo(priya)).toHaveLength(1);
  });
  it('tries two and no more when the mail server is away', async () => {
    await scored([...ROWS, ['Gorse', 'Una Hart', 0.5, 300]]);
    await member('Una Hart');
    await on();
    await due();
    let asked = 0;
    const away = async () => {
      asked++;
      throw new Error('away');
    };
    await expect(send({ send: away })).rejects.toThrow('away');
    expect(asked).toBe(2);
    await again();
    await send();
    expect(box).toHaveLength(3);
  });
  it('tries an address again that is only not taken for now', async () => {
    await scored(ROWS);
    await on();
    await due();
    await send(refusing(450));
    expect(mailTo(tom)).toHaveLength(1);
    await again();
    await send();
    expect(mailTo(priya)).toHaveLength(1);
  });
  it('goes on with the others when one cannot be made', async () => {
    await scored(ROWS);
    await on();
    await due();
    await send({ send: async () => Promise.reject(new Error('away')) }).catch(() => {});
    // A reason without its fact
    await t.asAdmin(
      (admin) => admin`update churngrid.scores set reasons = '[[7, 1, 5]]' where owner ilike 'priya nair'`,
    );
    await again();
    await expect(send()).rejects.toThrow('reason');
    expect(mailTo(tom)).toHaveLength(1);
    // Hers waits for a later try, and keeps nobody waiting until then
    await send();
    expect(box).toHaveLength(1);
  });
  it('goes on with the others when one address is not taken', async () => {
    await scored(ROWS);
    await on();
    await due();
    await send(refusing(550));
    expect(mailTo(tom)).toHaveLength(1);
    expect((await sent()).toSorted()).toEqual([
      ['Priya Nair', 'refused', null],
      ['Tom Reed', 'sent', 1],
    ]);
    await again();
    await send();
    expect(box).toHaveLength(1);
  });
});

it('compares with the scores of about a week ago, by the same version only', async () => {
  await scored([['Alder', 'Priya Nair', 0.3]], { day: weekAgo });
  // What changed since the last email came with the scores of the day after it
  await scored([['Alder', 'Priya Nair', 0.5]], { day: sixDaysAgo, later: 500 });
  await scored([['Alder', 'Priya Nair', 0.45]], { day: today, later: 1000 });
  await scored(ROWS, { later: 2000 });
  const read = async () => (await digests.preview(harbour, { goal, manager: 'Priya Nair' })).text;
  expect(await read()).toContain('Up from 30% on');
  expect(await read()).toMatch(/Cedar Ltd\n.*\n {3}New since/);
  await t.asAdmin((admin) => admin`delete from churngrid.runs where day in (${weekAgo}, ${sixDaysAgo})`);
  expect(await read()).not.toMatch(/Up from|New since/);
});

it('shows the email as it will be, and sends a test of it to whoever asks', async () => {
  await scored(ROWS);
  const asks = as(await member('Marta Ellis'));
  await digests.set(harbour, { goal, names: false, band: 'high', many: 3 });
  const shown = await digests.preview(asks, { goal, manager: 'Tom Reed' });
  expect(shown).toMatchObject({ to: 'Tom Reed', subject: '1 client to look at this week' });
  expect(shown.text).toMatch(/1\. Birch\n/);
  const why = async (manager: string) => (await digests.preview(asks, { goal, manager })).why;
  expect([shown.why, await why('Old Hand')]).toEqual([null, 'waits']);
  await digests.choose(asks, { goal, manager: 'Old Hand', person: 'none' });
  await digests.set(harbour, { goal, band: 'medium' });
  await t.asAdmin((admin) => admin`update churngrid.memberships set no_mail = '{digest}' where user_id = ${priya}`);
  expect([await why('Old Hand'), await why('Priya Nair')]).toEqual(['off', 'stopped']);
  await digests.set(harbour, { goal, band: 'high' });
  await digests.test(asks, { goal, manager: 'Tom Reed' });
  await send();
  expect(box).toMatchObject([{ subject: 'Test: 1 client to look at this week' }]);
  expect(box[0]?.to).toContain(asks.actor.id.toLowerCase());
  expect(box[0]?.text).toMatch(/^Hello Marta Ellis,\n\n.*1 of the clients of Tom Reed is at high risk/);
  for (let n = 1; n < 10; n++) await digests.test(asks, { goal, manager: 'Tom Reed' });
  await expect(digests.test(asks, { goal, manager: 'Tom Reed' })).rejects.toThrow('ten tests');
  // The name of an account manager is out of the data, so it does not stay
  const kept = await t.asAdmin((admin) => admin`select test_of from churngrid.digest_sends where sent_at is not null`);
  expect(kept).toEqual([{ test_of: null }]);
  await expect(digests.test(asks, { goal, manager: 'Nobody' })).rejects.toThrow('Load the page again');
});

it('keeps who got one and how many clients it listed, and nothing of what it said', async () => {
  await scored(ROWS);
  await on({ day: 'Friday', band: 'all' });
  await digests.choose(harbour, { goal, manager: 'Old Hand', person: tom });
  await due();
  await send();
  expect((await said()).toSorted()).toEqual([
    'Weekly digest sent, with 2 records',
    'Weekly digest sent, with 3 records',
    'Weekly digest switched on, Fridays at 08:00',
    'Weekly digest: chose who gets the list of one account manager',
    'Weekly digest: the day changed to Friday',
    'Weekly digest: who is included changed to any risk',
  ]);
  const rows = await t.db.withTenant(harbour, (tx) => tx.select().from(schema.digestSends));
  expect(rows).toHaveLength(2);
  expect(JSON.stringify([await said(), rows])).not.toMatch(/Alder|Birch|Old Hand|Priya|£/);

  await t.asAdmin(
    (admin) => admin`update churngrid.digest_sends set due_at = now() - interval '91 days' where user_id = ${tom}`,
  );
  await tidyDigests(t.db);
  const left = await t.db.withTenant(harbour, (tx) =>
    tx.select({ n: sql<number>`count(*)::integer` }).from(schema.digestSends).where(eq(schema.digestSends.userId, tom)),
  );
  expect(left).toEqual([{ n: 0 }]);
});
