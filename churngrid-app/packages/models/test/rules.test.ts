/** What the database refuses, whatever the application does (plan, section 12). */
import { newId } from '@churngrid/contract';
import { eq, schema, type Tenant } from '@churngrid/db';
import { startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { question } from './question.ts';

const { datasets, modelVersions, promotions } = schema;
let t: TestDatabase;
beforeAll(async () => {
  t = await startDatabase();
});
afterAll(() => t?.stop());

/** What the database said, which is inside what drizzle says. */
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (e: Error) => String((e.cause as Error | undefined)?.message ?? e.message),
  );

it('has one live version for a question at most, and none that is no better than guessing', async () => {
  const q = await question(t.db);
  const [first, second, luck] = [await q.add('good'), await q.add('useful'), await q.add('guessing')];
  await q.move(first, 'live');
  expect(await refusal(q.move(second, 'live'))).toContain('model_versions_live');
  expect(await refusal(q.move(luck, 'live'))).toContain('check constraint');
  expect(await refusal(q.move(luck, 'waiting'))).toContain('check constraint');
  expect(await refusal(q.add('guessing', 'live'))).toContain('check constraint');
  // Another question has one of its own
  const other = await question(t.db);
  await other.move(await other.add('good'), 'live');
});

it('lets a version take only the steps of the plan', async () => {
  const q = await question(t.db);
  const id = await q.add('good');
  expect(await refusal(q.move(id, 'retired'))).toContain('A version that is candidate cannot become retired');
  for (const stage of ['waiting', 'candidate', 'waiting', 'live'] as const) await q.move(id, stage);
  for (const stage of ['candidate', 'waiting'] as const)
    expect(await refusal(q.move(id, stage))).toContain(`cannot become ${stage}`);
  for (const stage of ['retired', 'waiting', 'retired', 'live'] as const) await q.move(id, stage);
});

it('never changes what a version learned from, or how it did', async () => {
  const q = await question(t.db);
  const id = await q.add('weak');
  const change = (work: Parameters<typeof t.db.withTenant>[1], who: Tenant = q.who) =>
    refusal(t.db.withTenant(who, work));
  const mine = eq(modelVersions.id, id);
  expect(await change((tx) => tx.update(modelVersions).set({ result: {} }).where(mine))).toContain('permission denied');
  expect(await change((tx) => tx.update(modelVersions).set({ note: 'Better' }).where(mine))).toContain('permission');
  expect(await change((tx) => tx.delete(modelVersions).where(mine))).toContain('permission denied');
  expect(await change((tx) => tx.update(datasets).set({ mapNumber: 2 }))).toContain('permission denied');
});

it('has nobody approve their own request, and keeps what was decided', async () => {
  const q = await question(t.db);
  const version = await q.add('good');
  const me = q.who.actor.id;
  const id = newId('promotion');
  const asked = {
    ...q.ours,
    versionId: version,
    reason: 'Finds more of them',
    requestedBy: me,
    was: 'candidate',
  } as const;
  const run = (work: Parameters<typeof t.db.withTenant>[1]) => refusal(t.db.withTenant(q.who, work));
  expect(await run((tx) => tx.insert(promotions).values({ ...asked, id, state: 'waiting' }))).toBeNull();
  // One request at a time, and a reason that says something
  const again = newId('promotion');
  expect(await run((tx) => tx.insert(promotions).values({ ...asked, id: again, state: 'waiting' }))).toContain(
    'promotions_waiting',
  );
  expect(
    await run((tx) =>
      tx.insert(promotions).values({ ...asked, id: again, state: 'live', decidedAt: new Date(), reason: ' better  ' }),
    ),
  ).toContain('check constraint');
  const decide = (values: Partial<typeof promotions.$inferInsert>) =>
    run((tx) =>
      tx
        .update(promotions)
        .set({ decidedAt: new Date(), ...values })
        .where(eq(promotions.id, id)),
    );
  expect(await decide({ state: 'live', decidedBy: me })).toContain('check constraint');
  expect(await decide({ state: 'refused', decidedBy: 'usr_other' })).toContain('check constraint');
  expect(await decide({ state: 'live' })).toContain('row-level security');
  expect(await decide({ state: 'live', decidedBy: 'usr_other' })).toBeNull();
  // Nothing happens any more, whatever is asked for
  await decide({ state: 'refused', decidedBy: 'usr_third', refusal: 'Changed my mind' });
  const [kept] = await t.db.withTenant(q.who, (tx) => tx.select().from(promotions).where(eq(promotions.id, id)));
  expect(kept).toMatchObject({ state: 'live', decidedBy: 'usr_other', refusal: null });
});
