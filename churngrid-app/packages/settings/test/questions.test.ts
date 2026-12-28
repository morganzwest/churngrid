import { newId, PURPOSES } from '@churngrid/contract';
import { schema, type Tenant } from '@churngrid/db';
import { read } from '@churngrid/ledger';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FIRST, firstQuestion, fitBands, goal, live, Questions } from '../src/index.ts';

let t: TestDatabase;
let questions: Questions;
let who: Required<Tenant>;
let first: string;
beforeAll(async () => {
  t = await startDatabase();
  questions = new Questions(t);
});
afterAll(() => t?.stop());
beforeEach(async () => {
  who = await makeTenant(t.db);
  first = await t.db.withTenant(who, (tx) => firstQuestion(tx, who));
});
const inside = <T>(work: Parameters<typeof t.db.withTenant<T>>[1], tenant = who) => t.db.withTenant(tenant, work);
const trail = () => inside(async (tx) => (await read(tx, {}, 20)).map((e) => [e.type, e.text]));
const { leave, late } = PURPOSES;

describe('the questions of a workspace', () => {
  it('begin in the setup guide, each with words of its own', async () => {
    const { id } = await questions.add(who, { purpose: 'late' });
    const again = await questions.add(who, { purpose: 'late' });
    expect((await questions.list(who)).questions).toEqual([
      { id: first, question: leave.question, slug: 'clients-who-may-leave', setup: 'purpose', versions: 0, live: null },
      { id, question: late.question, slug: 'accounts-that-may-pay-late', setup: 'purpose', versions: 0, live: null },
      expect.objectContaining({ id: again.id, slug: 'accounts-that-may-pay-late-2' }),
    ]);
    expect((await trail())[0]).toEqual(['goal.created', 'Question added: Accounts that may pay late 2']);
  });
  it('are at most twenty', async () => {
    for (let n = 1; n < 20; n++) await questions.add(who, { purpose: 'own' });
    await expect(questions.add(who, { purpose: 'own' })).rejects.toThrow('A workspace can hold 20 questions.');
  });
  it.each(['organisation', 'workspace'])('are nobody else’s, not even in another %s', async (another) => {
    let other = await makeTenant(t.db, 'Tidewell Payroll');
    if (another === 'workspace') {
      other = { ...who, workspaceId: newId('workspace') };
      const { orgId, workspaceId: id } = other;
      await inside((tx) => tx.insert(schema.workspaces).values({ id, orgId, name: 'Another' }), other);
    }
    const form = { goal: first, seen: 1 };
    expect(await questions.list(other)).toEqual({ questions: [] });
    for (const work of [
      () => questions.page(other, first),
      () => questions.change(other, { ...form, question: leave.question }),
      () => questions.setBands(other, { ...form, high: 0.5, medium: 0.4 }),
      () => questions.versions(other, { goal: first, kind: 'bands' }),
      () => questions.version(other, { goal: first, kind: 'bands', number: 1 }),
      () => questions.restore(other, { ...form, kind: 'bands', number: 1 }),
      () => questions.step(other, { goal: first, step: 'map' }),
      () => questions.finish(other, { goal: first }),
    ])
      await expect(work()).rejects.toThrow('There is no such question.');
  });
});

describe('the setup guide', () => {
  it('remembers the furthest step, and is finished once', async () => {
    const step = async () => (await questions.list(who)).questions[0]?.setup;
    await questions.step(who, { goal: first, step: 'prepare' });
    expect(await step()).toBe('prepare');
    await questions.step(who, { goal: first, step: 'connect' });
    expect(await step()).toBe('prepare');
    await questions.finish(who, { goal: first });
    await questions.finish(who, { goal: first });
    expect(await step()).toBeNull();
    await questions.step(who, { goal: first, step: 'result' });
    expect(await step()).toBeNull();
    expect((await trail()).filter(([, text]) => text === 'Setup finished')).toHaveLength(1);
  });
});

describe('changing a question', () => {
  const change = (more: object, seen = 1) =>
    questions.change(who, { goal: first, seen, question: { ...leave.question, ...more } });

  it('makes a version that says what changed, and nothing when nothing did', async () => {
    expect(await change({ noun: 'Client' })).toEqual({ number: 1 });
    expect(await change({ horizon: 60 })).toEqual({ number: 2 });
    const [now] = (await questions.versions(who, { goal: first, kind: 'question' })).versions;
    expect(now).toMatchObject({ number: 2, note: 'Looks 60 days ahead instead of 90' });
    expect((await trail())[0]).toEqual(['goal.changed', 'Question v2 saved']);
  });
  it('is refused over somebody else’s change, and with a name that is taken', async () => {
    await questions.add(who, { purpose: 'late' });
    await expect(change({ name: 'accounts that may pay LATE!' })).rejects.toMatchObject({
      errors: [{ field: 'name', message: 'Another question here has this name.' }],
    });
    await change({ horizon: 30 });
    await expect(change({ horizon: 60 })).rejects.toThrow('Somebody else saved this while you were changing it.');
  });
  it('lets only one of two people through at the same moment', async () => {
    const ends = await Promise.allSettled([change({ horizon: 30 }), change({ horizon: 60 })]);
    expect(ends.map((e) => e.status).toSorted()).toEqual(['fulfilled', 'rejected']);
  });
  it('can be undone, which is one more version', async () => {
    await change({ horizon: 60 });
    const at = { goal: first, kind: 'question' } as const;
    await expect(questions.restore(who, { ...at, seen: 2, number: 2 })).rejects.toThrow('is the one in use');
    expect(await questions.restore(who, { ...at, seen: 2, number: 1 })).toEqual({ number: 3 });
    expect((await questions.page(who, first)).question).toEqual(leave.question);
    const three = await questions.version(who, { ...at, number: 3, against: 2 });
    expect(three.note).toBe('Restored from v1');
    expect(three.differences.map((d) => d.setting)).toEqual(['Question', 'Looks ahead']);
    await expect(questions.version(who, { ...at, number: 9 })).rejects.toThrow('This is no longer here.');
  });
  it('does not bring back a name that another question has by now', async () => {
    await change({ name: 'Going soon' });
    await questions.add(who, { purpose: 'leave' });
    const back = questions.restore(who, { goal: first, kind: 'question', seen: 2, number: 1 });
    await expect(back).rejects.toThrow('has the name of this version now');
  });
});

describe('the bands', () => {
  const set = (high: number, medium: number, seen = 1) => questions.setBands(who, { goal: first, seen, high, medium });
  it('are saved with a note, and have to be in order', async () => {
    await expect(set(0.2, 0.2)).rejects.toMatchObject({ errors: [{ field: 'medium' }] });
    expect(await set(0.25, 0.1)).toEqual({ number: 1 });
    expect(await set(0.4, 0.1)).toEqual({ number: 2 });
    const page = await questions.page(who, first);
    expect(page).toMatchObject({ bands: { high: 0.4, medium: 0.1 }, bandsNumber: 2, spread: null });
    const [now] = (await questions.versions(who, { goal: first, kind: 'bands' })).versions;
    expect(now?.note).toBe('High risk from 40% instead of 25%');
  });
  it('fit a common outcome after the first training, unless somebody has set them', async () => {
    const bands = () => inside(async (tx) => (await live(tx, first, 'bands'))?.body);
    const fit = (rate: number) => inside((tx) => fitBands(tx, who, first, rate));
    await fit(0.05);
    expect(await bands()).toEqual(FIRST.bands);
    await fit(0.34);
    expect(await bands()).toEqual({ high: 0.55, medium: 0.35 });
    const [now] = (await questions.versions(who, { goal: first, kind: 'bands' })).versions;
    expect(now?.note).toBe('Raised, because 34% of the rows in the test are clients that left');
    await fit(0.6);
    expect(await bands()).toEqual({ high: 0.55, medium: 0.35 });
  });
  it('stay where they are once the guide is finished', async () => {
    await questions.finish(who, { goal: first });
    await inside((tx) => fitBands(tx, who, first, 0.34));
    expect((await questions.page(who, first)).bands).toEqual(FIRST.bands);
  });
  it('are shown over the newest scores, whole percent by whole percent', async () => {
    const { orgId, workspaceId } = who;
    const ours = { orgId, workspaceId, goalId: first };
    const [dataset, version] = [newId('dataset'), newId('modelVersion')];
    const day = new Date().toISOString().slice(0, 10);
    const run = async (at: Date, chances: number[]) => {
      const id = newId('run');
      await inside(async (tx) => {
        await tx.insert(schema.runs).values({
          ...{ id, ...ours, versionId: version, at, why: 'hand', person: 'system', day, copied: day, horizon: 90 },
          ...{ high: 0.25, medium: 0.1, records: 1, highRecords: 0, mediumRecords: 0, unvalued: 0 },
          ...{ startingPoint: 0.1, windows: [90], results: { fingerprint: '', size: 0 }, tables: [], facts: [] },
        });
        await tx.insert(schema.scores).values(
          chances.map((chance, n) => ({
            ...{ orgId, workspaceId, goalId: first, runId: id, at, recordId: `C-${n}`, name: null, owner: null },
            ...{ rank: n + 1, chance, value: null, newlyHigh: false, reasons: [] },
          })),
        );
      });
    };
    await inside(async (tx) => {
      await tx.insert(schema.datasets).values({
        ...{ id: dataset, ...ours, questionNumber: 1, mapNumber: 1, recipeNumber: 1, copies: [], result: {} },
      });
      await tx.insert(schema.modelVersions).values({
        ...{ id: version, ...ours, datasetId: dataset, number: 1, note: '', person: 'system' },
        ...{ stage: 'live', result: { methods: [{ quality: 'good' }] } },
      });
    });
    await run(new Date(Date.now() - 1000), [0.5]);
    await run(new Date(), [1, 0.259, 0.25, 0.2499, 0.1, 0.0999, 0.001]);
    const { spread } = await questions.page(who, first);
    const from = (percent: number) => spread?.slice(percent).reduce((all, n) => all + n, 0);
    // The same lines that a run draws: 0.25 is high, and 0.2499 is not
    expect([spread?.length, from(0), from(10), from(25), from(26), from(99)]).toEqual([100, 7, 5, 3, 1, 1]);
    expect((await questions.list(who)).questions[0]).toMatchObject({ versions: 1, live: { number: 1, horizon: 90 } });
    expect((await inside((tx) => goal(tx, first))).id).toBe(first);
  });
});
