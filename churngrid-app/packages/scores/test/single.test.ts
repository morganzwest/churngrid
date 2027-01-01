import { createHash } from 'node:crypto';
import { Fault, type ScoreRequest, type Value } from '@churngrid/contract';
import { eq, schema, sql } from '@churngrid/db';
import { type Outside, Refused } from '@churngrid/egress';
import { Records } from '@churngrid/maps';
import { save } from '@churngrid/settings';
import { MOST_WAYS } from '@churngrid/sources';
import { Webhooks } from '@churngrid/webhooks';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { csv } from '../../maps/test/start.ts';
import { clients, HEAD } from '../../models/test/clients.ts';
import { fault, looked, send as sendFile, settled, somebody, type Workspace } from '../../sources/test/start.ts';
import { type Sent, SingleScores } from '../src/index.ts';
import { CALLS, COUNT, calls } from './calls.ts';
import { startScores } from './start.ts';

const {
  companyAnswers,
  ledgerEntries,
  modelVersions,
  recordChanges,
  scores,
  settingVersions,
  singleScores,
  webhookCalls,
} = schema;
let a: Awaited<ReturnType<typeof startScores>>;
let made: Awaited<ReturnType<typeof a.live>>;
let single: SingleScores;
beforeAll(async () => {
  a = await startScores();
  single = new SingleScores(a.engined, a.s.copies);
});
afterAll(() => a?.stop());
const inside = <T>(who: Workspace, work: Parameters<typeof a.s.t.db.withTenant<T>>[1]) =>
  a.s.t.db.withTenant(who, work);
const kept = (who: Workspace) => inside(who, (tx) => tx.select().from(singleScores).orderBy(singleScores.at));
const entries = (who: Workspace, type: string) =>
  inside(who, (tx) => tx.select().from(ledgerEntries).where(eq(ledgerEntries.type, type)).orderBy(ledgerEntries.seq));

/** Everything about a client, as another system would send it. */
async function asSent(id: string): Promise<Sent> {
  const { main, tables } = await a.scores.rows(made.who, { record: id });
  return {
    record: Object.fromEntries(main.filter((r) => r.use !== 'outcome').map((r) => [r.column, r.value])),
    related: Object.fromEntries(
      tables.map((t) => [
        t.name.toLowerCase(),
        t.rows.map((row) => Object.fromEntries(t.columns.map((c, i) => [c, row[i] ?? null]))),
      ]),
    ),
  };
}
const GOOD = {
  'Client ID': 'NEW-1',
  'Company Name': 'Quayside Joinery Ltd',
  'Support Plan': 'None',
  Seats: 12,
  'Client Since': '2025-03-14',
  'Monthly Fee': 480,
};
const send = (change: Record<string, Value> = {}, related: Sent['related'] = {}) =>
  single.score(made.who, { sent: { record: { ...GOOD, ...change }, related } });
/** Changes the steps of the recipe that the version learned with. */
const steps = (change: (all: object[]) => object[]) =>
  inside(made.who, async (tx) => {
    const [recipe] = await tx.select().from(settingVersions).where(eq(settingVersions.kind, 'recipe'));
    const body = recipe?.body as { steps: object[] };
    return a.s.t.asAdmin(
      (admin) =>
        admin`update churngrid.setting_versions set body = ${admin.json({ ...body, steps: change(body.steps) } as never)}
               where goal_id = ${recipe?.goalId ?? ''} and kind = 'recipe' and number = ${recipe?.number ?? 0}`,
    );
  });
const today = (ago = 0) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
/** What was refused, by field. */
const refused = (work: Promise<unknown>) =>
  work.then(
    () => 'taken',
    (e) => (e instanceof Fault ? Object.fromEntries(e.errors.map((x) => [x.field, x.message])) : e),
  );

it('gives the same answer by ID, sent and in a run (NFR-10)', async () => {
  made = await a.live();
  const { page, who } = made;
  for (const { id, name } of [page.first[0], page.first[3], page.squares.at(-1)].flatMap((c) => c ?? [])) {
    const { client } = await a.scores.client(who, { record: id });
    const byId = await single.score(who, { id });
    const sent = await single.score(who, { sent: await asSent(id) });
    for (const one of [byId, sent]) {
      expect(one).toMatchObject({ record: id, name, version: 1, band: client.band, horizon: page.run?.horizon });
      expect(one.chance).toBeCloseTo(client.chance, 4);
      expect(one.starting_point).toBeCloseTo(client.starting_point, 4);
      expect(one.value).toBeCloseTo(client.value ?? 0, 1);
      expect(one.reasons[0]?.label).toBe(client.reasons[0]?.label);
      expect(one.reasons[0]?.points).toBeCloseTo(client.reasons[0]?.points ?? 0, 2);
      // The start and every push add up to the chance (FR-87)
      const sum = one.reasons.reduce((all, r) => all + r.points, one.starting_point * 100);
      expect(sum).toBeCloseTo(one.chance * 100, 3);
      expect(one.warnings).toEqual([]);
      expect(one.took_ms).toBeGreaterThan(0);
    }
    // Somebody who types the rows in is not asked for the ID in each of them
    const bare = await asSent(id);
    for (const row of bare.related.calls ?? []) delete row['Client Ref'];
    expect((await single.score(who, { sent: bare })).chance).toBeCloseTo(client.chance, 4);
  }
});

it('refuses what cannot be right, with a message for each field (FR-81)', async () => {
  expect(await refused(send({ Colour: 'Red' }))).toEqual({ Colour: 'Not a column in the data map.' });
  expect(
    await refused(send({ Seats: 'many', 'Client Since': '14/03/2025', 'Monthly Fee': -5, 'Support Plan': true })),
  ).toEqual({
    Seats: 'Enter a number.',
    'Client Since': 'Enter a date such as 2025-03-14.',
    'Support Plan': 'Enter text.',
    'Monthly Fee': 'This cannot be below zero.',
  });
  expect(await refused(send({ 'Client Since': '2099-01-01' }))).toEqual({
    'Client Since': 'This date is in the future.',
  });
  expect(await refused(send({}, { Calls: [{ Minutes: 'long' }] }))).toEqual({
    Minutes: 'Calls row 1: Enter a number.',
  });
  expect(await refused(send({}, { Letters: [] }))).toEqual({ Letters: 'This table is not in the data map.' });
  expect(await refused(send({ 'Client ID': 'x'.repeat(201) }))).toEqual({
    'Client ID': 'An ID has at most 200 characters.',
  });
  for (const id of ['NEW\0', 'NEW\ud800'])
    expect(await refused(send({ 'Client ID': id }))).toEqual({
      'Client ID': 'This ID holds a character that cannot be kept. Leave it out.',
    });
  // It has become the ID of somebody else before anybody can read it
  // biome-ignore lint/correctness/noPrecisionLoss: that is what this is about
  expect(await refused(send({ 'Client ID': 9007199254740993 }))).toEqual({
    'Client ID': 'Send this as text. A number this long loses its last digits.',
  });
  expect(await refused(send({ 'Client ID': true }))).toEqual({ 'Client ID': 'Enter text.' });
  expect((await send({ 'Client ID': 451 })).record).toBe('451');
});
it('takes one ID in only so many ways, so that somebody can always say whose each is (FR-175)', async () => {
  const ways = Array.from({ length: MOST_WAYS + 1 }, (_, i) => `WAY${'-'.repeat(i)}5`);
  for (const id of ways.slice(0, MOST_WAYS)) expect((await send({ 'Client ID': id })).record).toBe(id);
  expect(await refused(send({ 'Client ID': ways.at(-1) ?? '' }))).toEqual({
    'Client ID': 'This ID was sent in 20 other ways already. Write it as it is in your data.',
  });
  // Nobody can shut out a client that way
  const real = made.page.first[0]?.id ?? '';
  await a.s.t.asAdmin(
    (admin) => admin`
      insert into churngrid.single_scores (id, org_id, workspace_id, goal_id, version_id, record_id, person, route, sent, chance, answer)
      select 'scr_' || lpad(n::text, 26, '0'), org_id, workspace_id, goal_id, version_id, replace(${real}, '-', repeat('.', n)), 'WAY', route, sent, chance, '{}'
        from (select * from churngrid.single_scores where goal_id = ${made.goal} limit 1) one, generate_series(1, 20) n`,
  );
  expect((await send({ 'Client ID': real })).record).toBe(real);
  expect(await refused(send({ 'Client ID': real.replace('-', ' ') }))).toMatchObject({
    'Client ID': expect.any(String),
  });
  // Those that were taken still are, and so is somebody else whose ID is only roughly like it
  expect((await send({ 'Client ID': ways[3] ?? '' })).record).toBe(ways[3]);
  expect((await send({ 'Client ID': 'WAY-50' })).record).toBe('WAY-50');
  expect(await inside(made.who, (tx) => tx.$count(singleScores, eq(singleScores.recordId, ways.at(-1) ?? '')))).toBe(0);
  await a.s.t.asAdmin(
    (admin) => admin`delete from churngrid.single_scores where record_id like 'WAY%' or person = 'WAY'`,
  );
}, 120_000);

it('scores what is unusual, with a warning (FR-81)', async () => {
  const said = async (work: ReturnType<typeof send>) => (await work).warnings.map((w) => w.message);
  const calls = { Calls: [{ 'Client Ref': 'NEW-1', 'Call Date': today(10), Minutes: 4 }] };
  expect(await said(send({}, calls))).toEqual([]);
  expect(await said(send({ 'Support Plan': null, Seats: '' }, calls))).toEqual([
    'Support plan is missing. The model treats it as unknown.',
    'Seats is missing. The model treats it as unknown.',
  ]);
  expect(await said(send({ 'Support Plan': 'Platinum' }, calls))).toEqual([
    'Support plan: “Platinum” was never seen in training, or too rarely. It counts as “other”.',
  ]);
  expect(await said(send({ Seats: 900 }, calls))).toEqual([
    expect.stringMatching(/^Seats is far above anything in training \(nothing was above \d+\), so take care\.$/),
  ]);
  expect(await said(send())).toEqual(['No calls were sent, so facts about them count as none.']);
  expect(await said(send({ 'Leaving Date': '2026-01-05' }, calls))).toEqual([
    'The outcome of this record has happened already.',
  ]);
  // Nobody can tell which calls are theirs, which is not the same as none (FR-118)
  const { reasons } = await send({}, { Calls: null });
  const none = await send();
  const ofCalls = (all: typeof reasons) => all.filter((r) => /call/i.test(r.label)).map((r) => r.value);
  expect(ofCalls(reasons).length).toBeGreaterThan(0);
  expect(ofCalls(reasons).every((v) => v === null)).toBe(true);
  expect(ofCalls(none.reasons)).toContain(0);
  // What nobody could keep is made fit, and the spaces around an ID are not a part of it
  const odd = await send({
    'Client ID': ' NEW-2 ',
    'Company Name': `Quay\0side ${'x'.repeat(9000)}`,
    'Support Plan': 'No\0',
  });
  expect(odd).toMatchObject({ record: 'NEW-2', name: expect.stringMatching(/^Quay side x{390}$/) });
  // One without an ID is new to everybody
  const { record, id } = await send({ 'Client ID': '' });
  expect(record).toBeNull();
  expect(id).toMatch(/^scr_/);
});

it('keeps each answer as it was given (FR-83)', async () => {
  const { who, goal, page } = made;
  const before = (await kept(who)).length;
  const id = page.first[1]?.id ?? '';
  const answer = await single.score(who, { goal, id });
  const all = await kept(who);
  expect(all).toHaveLength(before + 1);
  expect(all.at(-1)).toMatchObject({
    id: answer.id,
    recordId: id,
    person: who.actor.id,
    chance: answer.chance,
    at: answer.at,
    answer: { ...answer, at: null },
  });
  expect((await entries(who, 'score.single')).at(-1)).toMatchObject({
    text: 'One record scored with version 1',
    ref: answer.id,
    detail: { version: 1, sent: false, record: id },
  });
  const { recent, ...form } = await single.page(who);
  expect(recent[0]).toMatchObject({ id: answer.id, record: id, name: answer.name, version: 1, band: answer.band });
  expect(form).toMatchObject({ live: 1, id: 'Client ID', tables: [{ name: 'Calls', dated: true }] });
  expect(form.columns.map((c) => c.name)).toEqual(
    expect.arrayContaining(['Client ID', 'Company Name', 'Support Plan', 'Seats', 'Client Since', 'Monthly Fee']),
  );
  expect(form.columns.map((c) => c.name)).not.toContain('Leaving Date');
  expect(form.columns.find((c) => c.name === 'Support Plan')?.values.sort()).toEqual(['Basic', 'Full', 'None']);
  expect(form.tables[0]?.columns.map((c) => c.name)).toContain('Call Date');
});

it('shows how the version reacts to a "what if", and never keeps it (FR-84)', async () => {
  const { who, page } = made;
  const before = (await kept(who)).length;
  const none = (await a.scores.clients(who, { search: '', sort: 'chance', down: true, page: 0 })).rows[0];
  const id = none?.id ?? '';
  const base = await single.score(who, { id, move: [] });
  expect(base).toMatchObject({ id: null, version: 1 });
  expect(base.chance).toBeCloseTo(none?.chance ?? 0, 4);
  const plan = (await single.page(who)).moves.find((m) => m.label === 'Support plan');
  const full = await single.score(who, { id, move: [{ fact: plan?.fact ?? '', value: 'Full' }] });
  expect(full.chance).toBeLessThan(base.chance);
  expect(full.reasons.find((r) => r.fact === plan?.fact)?.value).toBe('Full');
  // The fee that is moved to is the one at risk
  const fee = (await single.page(who)).moves.find((m) => m.label === 'Monthly fee')?.fact ?? '';
  const [once, twice] = [
    await single.score(who, { id, move: [{ fact: fee, value: 100 }] }),
    await single.score(who, { id, move: [{ fact: fee, value: 200 }] }),
  ];
  expect((twice.value ?? 0) / twice.chance).toBeCloseTo((2 * (once.value ?? 0)) / once.chance, 4);
  expect(await fault(single.score(who, { id, move: [{ fact: 'nothing', value: 1 }] }))).toMatch(/does not know/);
  expect(await kept(who)).toHaveLength(before);
  expect((await single.page(who)).recent.every((r) => r.record !== id)).toBe(true);
  // It shows everything about a client, and moving a slider ten times is still one look
  expect((await entries(who, 'record.viewed')).filter((e) => e.text.includes('what-if'))).toMatchObject([
    { text: 'One record opened for a what-if', ref: id },
  ]);
  expect(page.live).toBe(1);
});

it('tells other systems once that a record became high risk', async () => {
  const { who, goal, page } = made;
  await new Webhooks({
    ...a.s.parts,
    outside: { connect: async () => ({ destroy() {} }) } as unknown as Outside,
  }).add(who, { url: 'https://hooks.harbour.example/churngrid', events: ['score.high'] });
  await inside(who, (tx) => save(tx, who, goal, 'bands', { body: { high: 0.03, medium: 0.02 }, note: 'Lower' }));
  const record = { 'Client ID': 'NEW-7', 'Support Plan': 'None' };
  const [first, second] = await Promise.all([send(record), send(record)]);
  expect(first.band).toBe('high');
  // Everybody who was high in the run stays so, and nobody is told again
  await a.s.t.asAdmin(
    (admin) => admin`update churngrid.scores set chance = 0.5 where record_id = ${page.first[0]?.id ?? ''}`,
  );
  await single.score(who, { id: page.first[0]?.id ?? '' });
  // Nor about somebody who is known here, by values that were sent
  const low = (await a.scores.clients(who, { search: '', sort: 'chance', down: false, page: 0 })).rows[0]?.id ?? '';
  expect((await send({ 'Client ID': low, 'Support Plan': 'None' })).band).toBe('high');
  const calls = await inside(who, (tx) => tx.select().from(webhookCalls));
  expect(calls.map((c) => JSON.parse(c.body ?? ''))).toMatchObject([
    {
      type: 'score.high',
      data: {
        score_id: expect.stringMatching(/^scr_/),
        record_id: 'NEW-7',
        band: 'high',
        probability: Number(second.chance.toFixed(4)),
        model_version: 1,
        model_tested: true,
      },
    },
  ]);
});

it('gives other systems the latest answer, and writes down once that they read it', async () => {
  const { who, goal, page } = made;
  const id = page.squares.at(-2)?.id ?? '';
  const { client } = await a.scores.client(who, { record: id });
  const ofRun = await single.latest(who, { goal: 'clients-who-may-leave', id });
  expect(ofRun).toMatchObject({ id: null, record: id, chance: client.chance, value: client.value, took_ms: null });
  expect(ofRun.run).toMatch(/^run_/);
  expect(ofRun.reasons.map((r) => r.points)).toEqual(client.reasons.map((r) => r.points));
  const own = await single.score(who, { goal, id });
  expect(await single.latest(who, { goal, id })).toEqual(own);
  // Values that somebody sends about a client are kept, and never stand for what is known here
  await single.score(who, { goal, sent: { record: { ...GOOD, 'Client ID': id }, related: {} } });
  expect(await single.latest(who, { goal, id })).toEqual(own);
  const sent = await send({ 'Client ID': 'NEW-3' });
  expect(await single.latest(who, { goal, id: 'NEW-3' })).toEqual(sent);
  expect((await entries(who, 'record.viewed')).filter((e) => e.text.includes('another system'))).toMatchObject([
    { text: 'The latest score of one record read by another system', ref: id },
    { ref: 'NEW-3' },
  ]);
  expect(await fault(single.latest(who, { goal, id: 'C-0' }))).toBe('No client with this ID was scored here.');
  expect(await fault(single.latest(await somebody(a.s.t.db), { goal, id }))).toBeDefined();
});

it('does nothing twice for a request that is sent again (FR-121)', async () => {
  const { who, goal, page } = made;
  const [id = '', other = ''] = page.squares.slice(-4).map((s) => s.id);
  const print = (words: string) => createHash('sha256').update(words).digest();
  const retry = (key: string, asked = 1) => ({ key: print(key), asked: new Uint8Array(32).fill(asked) });
  const before = (await kept(who)).length;
  const [first, ...same] = await Promise.all(
    Array.from({ length: 3 }, () => single.score(who, { goal, id, retry: retry('crm-1') })),
  );
  for (const answer of [...same, await single.score(who, { goal, id, retry: retry('crm-1') })])
    expect(answer).toEqual(first);
  expect(await kept(who)).toHaveLength(before + 1);
  expect(await fault(single.score(who, { goal, id: other, retry: retry('crm-1', 2) }))).toMatch(/different request/);
  // Another key may choose the same words
  const someone = { ...who, actor: { ...who.actor, id: 'another key' } };
  expect((await single.score(someone, { goal, id: other, retry: retry('crm-1', 2) })).record).toBe(other);
  // What was refused may be put right and sent again
  expect(await fault(single.score(who, { goal, id: 'C-0', retry: retry('crm-2') }))).toBeDefined();
  await single.score(who, { goal, id, retry: retry('crm-2', 3) });
  // The next day it is a new request
  await a.s.t.asAdmin((admin) => admin`update churngrid.retries set at = now() - interval '25 hours'`);
  expect((await single.score(who, { goal, id, retry: retry('crm-1', 4) })).id).not.toBe(first?.id);
  expect(
    await a.s.t.asAdmin((admin) => admin`select retry from churngrid.retries where person = ${who.actor.id}`),
  ).toHaveLength(2);
  await a.s.t.db.withoutTenant((tx) => tx.execute(sql`select churngrid.retries_tidy()`));
  expect(
    await a.s.t.asAdmin((admin) => admin`select retry from churngrid.retries where person = ${who.actor.id}`),
  ).toEqual([{ retry: print('crm-1') }]);
});

it('knows about a company what Companies House has answered, and asks about nobody', async () => {
  const { who } = made;
  await a.enrich.setCompanies(who, { key: a.house.key });
  await inside(who, (tx) =>
    tx.insert(companyAnswers).values(
      ['05000123', '05000124'].map((number) => ({
        ...{ orgId: who.orgId, workspaceId: who.workspaceId, number, againAt: new Date(Date.now() + 1e9) },
        answer: { created: '2020-05-01', closed: null, from: null, until: null, late: [] },
      })),
    ),
  );
  const asked: unknown[] = [];
  const now = async (_: string, given: ScoreRequest) => {
    asked.push(given.one.companies);
    throw new Refused({ type: 'failed', problem: 'Enough' });
  };
  const looking = new SingleScores({ ...a.engined, engine: { now } as unknown as typeof a.engined.engine }, a.s.copies);
  const score = (number: string | null) =>
    fault(looking.score(who, { sent: { record: { ...GOOD, 'Company Name': number }, related: {} } }));
  const added = { id: 'stp_x', kind: 'companies', on: true, column: 'Company Name' };
  await score('5000123');
  await steps((all) => [...all, added]);
  for (const number of ['5000123', '09999999', null]) expect(await score(number)).toBe('Enough');
  await steps((all) => all.slice(0, -1));
  expect(asked).toEqual([
    undefined,
    [{ number: '5000123', created: '2020-05-01', closed: null, from: null, until: null, late: [] }],
    [],
    undefined,
  ]);
  await a.enrich.dropCompanies(who);
});

it('sends the engine what the facts look at, and no more', async () => {
  const { who, page } = made;
  let calls: object[] = [];
  let before: object[] = [];
  const now = async (_: string, { one, map }: ScoreRequest) => {
    calls = one.related.find((r) => r.table === map.joins[0]?.table)?.rows ?? [];
    throw new Refused({ type: 'failed', problem: 'Enough' });
  };
  const looking = new SingleScores({ ...a.engined, engine: { now } as unknown as typeof a.engined.engine }, a.s.copies);
  const columns = async () => {
    await fault(looking.score(who, { id: page.squares.at(-1)?.id ?? '' }));
    return [...new Set(calls.flatMap((row) => Object.keys(row)))].sort();
  };
  expect(await columns()).toEqual(['Call Date', 'Client Ref', 'Minutes']);
  await steps((all) => {
    before = all;
    return all.filter((s) => !('column' in s && s.column === 'Minutes'));
  });
  expect(await columns()).toEqual(['Call Date', 'Client Ref']);
  await steps(() => before);
});

it('takes the same names after somebody adds another table called that', async () => {
  const { who } = made;
  await a.addFile(who, 'Another phone system', 'Calls.csv', csv(['Number', 'Said'], [['1', 'Hello']]));
  // The data map tells the two apart by where they come from, so that name is taken as well
  for (const name of ['Calls', 'calls ', 'Calls, from Calls'])
    expect((await send({}, { [name]: [] })).id, name).toMatch(/^scr_/);
  expect((await single.page(who)).tables.map((t) => t.name)).toEqual(['Calls']);
});

it('knows nobody of another workspace', async () => {
  const { who, goal, page } = made;
  const id = page.first[0]?.id ?? '';
  const stranger = await somebody(a.s.t.db);
  expect(await fault(single.score(stranger, { goal, id }))).toBeDefined();
  expect(await fault(single.page(stranger, goal))).toBeDefined();
  expect(await kept(stranger)).toEqual([]);
  expect((await single.find(who, { search: id.toLowerCase() })).found[0]).toEqual({ id, name: page.first[0]?.name });
  // Many have it in their ID, and one is called that
  const [exact, ...others] = (await single.find(who, { search: 'client 10 ltd' })).found;
  expect([exact?.name, others]).toEqual(['Client 10 Ltd', []]);
  expect(await fault(single.find(stranger, { goal, search: '' }))).toBeDefined();
  expect(await fault(single.score(who, { id: 'C-0' }))).toBe('No active client with this ID is in the data.');
  const newcomer = await a.newcomer();
  expect(await fault(single.score(newcomer.who, { id }))).toBe('Put a version live before asking for scores.');
  expect(await fault(single.find(newcomer.who, { search: id }))).toMatch(/^Put a version live/);
  expect(await single.page(newcomer.who)).toMatchObject({ live: null, columns: [], moves: [], recent: [] });
});

it('takes what another system sends about a record, until a copy has it', async () => {
  const { who, goal, page } = made;
  const told: string[] = [];
  const records = new Records(a.s.parts, async (_, { workspaceId }) => void told.push(workspaceId));
  const [known, other, leaving] = page.first.map((c) => c.id);
  const put = (id = '', record: Record<string, Value> = {}, table = 'clients', by = who) =>
    records.put(by, { table, id, record });
  const [before, same] = [await single.score(who, { id: known }), await single.score(who, { id: other })];
  expect(await put(known, { 'Monthly Fee': 1 })).toMatchObject({ table: 'Clients', record_id: known, new: false });
  // A second client would take the calls of the first
  expect(await refused(put(known?.toLowerCase().replace('-', ''), { Seats: 3 }))).toHaveProperty('id');
  await put(known, { 'Monthly Fee': 77_000, 'Support Plan': null });
  const after = await single.score(who, { id: known });
  // What was not sent is as it was
  expect(after).toMatchObject({ name: before.name, record: known });
  expect(after.value).toBeGreaterThan(before.value ?? 0);
  expect(after.reasons.find((r) => r.label === 'Monthly fee')?.value).toBe(77_000);
  expect((await single.score(who, { id: other })).chance).toBe(same.chance);
  const { 'Client ID': _, ...rest } = GOOD;
  expect(await put('NEW-9', rest)).toMatchObject({ new: true });
  // Known by now, although nobody has been scored since
  expect(await refused(put('new 009', rest))).toHaveProperty('id');
  // Somebody who has left is nobody to score
  await put('NEW-8', { ...rest, 'Leaving Date': '2026-11-30' });
  // Whoever looks companies up hears of each that was kept
  expect(told).toEqual([who, who, who, who].map((w) => w.workspaceId));
  expect(await fault(single.score(who, { id: 'NEW-9' }))).toMatch(
    /^This client was not in the last scoring run\. If it is new/,
  );
  expect(await refused(put(known, { 'Monthly Fee': 'much', Colour: 'red' }))).toEqual({
    'Monthly Fee': 'Enter a number.',
    Colour: expect.stringMatching(/^No column of this name is copied/),
  });
  // Rows of another table are no records, and other workspaces have no such table
  const elsewhere = await somebody(a.s.t.db);
  for (const work of [() => put(known, {}, 'Calls'), () => put(known, {}, 'clients', elsewhere)])
    expect(await fault(work())).toMatch(/^No question has a main table of this name/);
  const written = await entries(who, 'record.sent');
  expect(written.map((e) => [e.text, e.ref])).toEqual(
    [known, known, 'NEW-9', 'NEW-8'].map((id) => ['One client sent by another system', id]),
  );
  // Whose ID it is, which a search asks later
  for (const { detail } of written) expect(detail).toEqual({ table: expect.any(String), column: 'Client ID' });

  await a.scores.scoreEveryone(who, { goal });
  const now = await a.scored(who);
  expect(now.run?.records).toBe((page.run?.records ?? 0) + 1);
  expect((await a.scores.client(who, { record: known ?? '' })).client.chance).toBeCloseTo(after.chance, 4);
  const added = await single.score(who, { id: 'NEW-9' });
  expect((await a.scores.client(who, { record: 'NEW-9' })).client.chance).toBeCloseTo(added.chance, 4);
  expect(added.name).toBe(GOOD['Company Name']);

  const waiting = () => inside(who, (tx) => tx.$count(recordChanges));
  expect(await waiting()).toBe(3);
  const main = (await a.s.sources.list(who)).sources.find((s) => s.name === 'Clients');
  expect((await a.s.sources.one(who, main?.id ?? '')).tables[0]?.later).toBe(3);
  const { sources } = await a.s.sources.list(who);
  const copyAgain = async (name: string, head: string[], rows: unknown[][], meanwhile = async () => {}) => {
    const source = sources.find((s) => s.name === name)?.id ?? '';
    const upload = await sendFile(a.s, who, `${name}.csv`, csv(head, rows));
    await looked(a.s, who, upload);
    await a.s.sources.replace(who, { id: source, upload });
    await meanwhile();
    expect((await settled(a.s, who, source)).status).toBe('ok');
  };
  // Another source says nothing about these
  await copyAgain('Calls', CALLS, calls());
  expect(await waiting()).toBe(3);
  const rows = clients({ count: COUNT }).map((row) => row.slice(0, -1));
  // What comes while it is copied may not be in it, but what the same record was sent before is
  await put(other, { 'Monthly Fee': 77_000 });
  await copyAgain('Clients', HEAD.slice(0, -1), rows, async () => void (await put(other, { Seats: 3 })));
  // The source has the last word, so everyone is scored again without what is gone
  const feeOf = async (record = '') =>
    (await a.scores.client(who, { record })).client.reasons.find((r) => r.label === 'Monthly fee')?.value;
  await expect.poll(() => feeOf(known), { timeout: 120_000 }).not.toBe(77_000);
  // But it has none about somebody whom it does not know
  expect((await a.scored(who)).run?.records).toBe((page.run?.records ?? 0) + 1);
  const left = async () => {
    const all = await inside(who, (tx) => tx.select().from(recordChanges).orderBy(recordChanges.recordId));
    return all.map((r) => [r.recordId, r.given]);
  };
  const sent = { 'Client ID': 'NEW-9', ...rest };
  expect(await left()).toEqual([
    [other, { 'Client ID': other, Seats: 3 }],
    ['NEW-8', { ...sent, 'Client ID': 'NEW-8', 'Leaving Date': '2026-11-30' }],
    ['NEW-9', sent],
  ]);
  // What comes later is added, also from two at the same moment
  await Promise.all([put('NEW-9', { Seats: 5 }), put('NEW-9', { 'Monthly Fee': 900 })]);
  expect((await left())[2]).toEqual(['NEW-9', { ...sent, Seats: 5, 'Monthly Fee': 900 }]);
  // Then the source has them, by an ID that it writes another way, and has somebody else no longer
  const theirs = HEAD.slice(0, -1).map((name) =>
    name === 'Client ID' ? 'new 009' : ((rest as Record<string, Value>)[name] ?? ''),
  );
  await copyAgain('Clients', HEAD.slice(0, -1), [...rows.filter(([id]) => id !== leaving), theirs], async () => {
    await put(leaving, { Seats: 3 });
    await put('NEW-9', { Seats: 6 });
  });
  expect((await left()).map(([id]) => id)).toEqual(['NEW-8']);
  await expect.poll(() => feeOf('new 009').catch(() => null), { timeout: 120_000 }).toBe(rest['Monthly Fee']);
  const newest = (await a.scored(who)).run?.id ?? '';
  const scoredNow = await inside(who, (tx) => tx.select().from(scores).where(eq(scores.runId, newest)));
  const ids = scoredNow.map((s) => s.recordId);
  expect(ids).toContain('new 009');
  for (const id of ['NEW-9', 'NEW-8', leaving]) expect(ids).not.toContain(id);

  // Nor does it stay when they are sent again long after they have left, although no copy has them
  await put(leaving, { Seats: 2 });
  await copyAgain('Clients', HEAD.slice(0, -1), [...rows.filter(([id]) => id !== leaving), theirs]);
  expect((await left()).map(([id]) => id)).toEqual(['NEW-8']);

  // One client that is sent in two ways at the same moment is still one
  let second: Promise<unknown> | undefined;
  const waits = () => a.s.t.asAdmin((sql) => sql`select 1 from pg_locks where locktype = 'advisory' and not granted`);
  const first = new Records(a.s.parts, async () => {
    second = refused(put('n 30', rest));
    await expect.poll(async () => (await waits()).length, { timeout: 20_000, interval: 20 }).toBeGreaterThan(0);
  });
  await first.put(who, { table: 'clients', id: 'N-30', record: rest });
  expect(await second).toHaveProperty('id');
  // It would be somebody of whom nothing is known
  expect(await fault(put('N-31', { 'Client ID': 'N-31' }))).toBe('Send at least one column besides the ID.');
  await put(other, { Seats: 3 });
  expect(await fault(put(other, { 'Company Name': 'x'.repeat(40_000) }))).toMatch(
    /^Too much was sent about this client/,
  );
  const [{ tableId = '' } = {}] = await inside(who, (tx) => tx.select().from(recordChanges));
  const fill = (many: number, name: string, fresh = false) =>
    a.s.t.asAdmin(
      (
        sql,
      ) => sql`insert into churngrid.record_changes (org_id, workspace_id, table_id, record_id, key, given, times, fresh)
        select ${who.orgId}, ${who.workspaceId}, ${tableId}, 'FILL-' || n, 'Client ID',
               jsonb_build_object('Company Name', ${name}::text), '{}', ${fresh} from generate_series(1, ${many}::int) n`,
    );
  const empty = () => a.s.t.asAdmin((sql) => sql`delete from churngrid.record_changes where record_id like 'FILL-%'`);
  await fill(4997, 'x');
  expect(await fault(put('N-31', rest))).toMatch(/^There is no room for more until “Clients” is copied again/);
  // One that is there already takes no more room
  await put(other, { Seats: 4 });
  await empty();
  // New ones never take the room for changes to others
  await fill(2498, 'x', true);
  expect(await fault(put('N-31', rest))).toMatch(/^There is no room for more new clients/);
  await put(known, { Seats: 4 });
  await empty();
  await fill(270, 'x'.repeat(30_000));
  expect(await fault(put('N-31', rest))).toMatch(/^There is no room for more/);
  await empty();
  expect(await left()).toHaveLength(4);
});

it('goes on answering while a version goes live (FR-105)', async () => {
  const { who, goal, page } = made;
  const id = page.first[0]?.id ?? '';
  await a.trained(who, goal);
  const { engine } = a.engined;
  const slow = new SingleScores(
    {
      ...a.engined,
      engine: {
        now: async (...asked: Parameters<typeof engine.now>) => {
          const answer = await engine.now(...asked);
          await a.putLive(who, goal, 2, 1);
          return answer;
        },
      } as typeof engine,
    },
    a.s.copies,
  );
  const before = (await kept(who)).length;
  expect(await fault(slow.score(who, { id }))).toBe('Another version has just gone live. Ask again.');
  expect(await kept(who)).toHaveLength(before);
  // Everyone is still being scored with it, and an ID can be asked for already
  expect(await single.score(who, { id })).toMatchObject({ version: 2, record: id });
  await a.scored(who);
});

it('goes on answering while nothing is copied, trained or done in turn, and nothing outside answers (NFR-7)', async () => {
  const { who, page } = made;
  await a.worker.stop();
  await Promise.all([a.s.reader.stop(), a.s.guard.stop()]);
  expect(await single.score(who, { id: page.first[0]?.id ?? '' })).toMatchObject({ version: 2 });
  expect(await send({ 'Client ID': 'NEW-7' })).toMatchObject({ version: 2, record: 'NEW-7' });
});

it('never answers with a version that was replaced (FR-105)', async () => {
  const { who, page } = made;
  const id = page.first[0]?.id ?? '';
  // What the engine remembers of a version that is gone is worth nothing
  await inside(who, (tx) => tx.update(modelVersions).set({ stage: 'retired' }).where(eq(modelVersions.stage, 'live')));
  expect(await fault(single.score(who, { id }))).toBe('Put a version live before asking for scores.');
});
