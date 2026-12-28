import { and, eq, inArray, ne, schema } from '@churngrid/db';
import { version } from '@churngrid/settings';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { csv } from '../../maps/test/start.ts';
import { fault, looked, send, settled, trail, type Workspace } from '../../sources/test/start.ts';
import { startRecipes } from './start.ts';

let a: Awaited<ReturnType<typeof startRecipes>>;
beforeAll(async () => {
  a = await startRecipes();
});
afterAll(() => a?.stop());

// The last one is never copied
const HEAD = [
  'Client ID',
  'Company Name',
  'Industry',
  'Employees',
  'Client Since',
  'Monthly Fee',
  'Leaving Date',
  'Contact Email',
];
const INDUSTRIES = ['Law', 'law', 'Technology', 'Technolgy', 'Retail', 'Retail', 'Retail'];
const day = (n: number) => String(1 + (n % 28)).padStart(2, '0');
const clients = Array.from({ length: 70 }, (_, n) => [
  `C-${1000 + n}`,
  `Client ${n} Ltd`,
  INDUSTRIES[n % INDUSTRIES.length],
  n % 10 ? 5 + n : null,
  `2024-01-${day(n)}`,
  100 + n,
  n % 5 ? null : `2025-06-${day(n)}`,
  `somebody${n}@client.example`,
]);
const tickets = Array.from({ length: 200 }, (_, n) => [`T-${n}`, `c${1000 + (n % 70)}`, `2025-05-${day(n)}`, n % 7]);

async function mapped(rows = clients) {
  const { who, goal } = await a.newcomer();
  const [main, ticket] = await Promise.all([
    a.add(who, 'Clients', HEAD, rows),
    a.add(who, 'Tickets', ['Ticket No', 'Client ID', 'Opened', 'Hours'], tickets),
  ]);
  await a.maps.suggest(who, { goal });
  await a.ready(who);
  return { who, goal, main, ticket };
}
async function cooked() {
  const made = await mapped();
  await a.maps.save(made.who, { goal: made.goal, note: 'First data map' });
  return { ...made, page: await a.cooked(made.who) };
}
const stepOf = (page: Awaited<ReturnType<typeof a.cooked>>, title: string) => {
  const step = page.steps.find((s) => s.title === title);
  if (!step) throw new Error(`${title} is not in ${page.steps.map((s) => s.title).join(', ')}`);
  return step;
};
const saved = (who: Workspace, goal: string, number?: number) =>
  a.s.t.db.withTenant(who, (tx) => version(tx, goal, 'recipe', number));

it('suggests the steps for a data map, and fits them to each new one without losing a decision', async () => {
  const { who, goal } = await mapped();
  // Nothing is made out of a draft
  expect(await a.recipes.page(who)).toMatchObject({
    map: null,
    version: null,
    steps: [],
    working: false,
    problem: null,
  });
  await a.maps.save(who, { goal, note: 'First data map' });
  expect(await a.recipes.page(who)).toMatchObject({ map: 1, behind: true, working: true });
  let page = await a.cooked(who);
  expect(page).toMatchObject({ version: { number: 1, note: 'Suggested steps', map: 1 }, behind: false, fresh: true });
  expect(page.steps.map((s) => [s.group, s.title])).toEqual(
    expect.arrayContaining([
      ['clean', 'Remove repeated records'],
      ['clean', 'Tidy spellings in industry'],
      ['join', 'Join Tickets'],
      ['derive', 'Monthly fee per employee'],
      ['derive', 'Tickets in the last 90 days'],
    ]),
  );
  expect(stepOf(page, 'Join Tickets').why).toContain('100% of rows have a match');

  // A switch is a draft until it is saved
  const change = stepOf(page, 'Change in tickets');
  await a.recipes.change(who, { goal, change: { step: change.id, on: false } });
  page = await a.cooked(who);
  expect(page.draft).not.toBeNull();
  expect(page.changed).toEqual([{ setting: 'Change in tickets', before: 'On', after: 'Off' }]);
  expect((await saved(who, goal))?.number).toBe(1);

  // Another map, while somebody has a draft of the recipe
  const column = (await a.ready(who)).map.name;
  expect(column).toBe('Company Name');
  await a.maps.change(who, { goal, change: { set: 'use', column: 'Employees', use: 'after' } });
  await a.maps.save(who, { goal, note: 'Without the employees' });
  expect(await fault(a.recipes.change(who, { goal, change: { step: change.id, on: true } }))).toContain('fitted');
  page = await a.cooked(who);
  expect(page).toMatchObject({ version: { number: 2, note: 'Updated for data map v2', map: 2 }, behind: false });
  expect(page.steps.map((s) => s.title)).not.toContain('Monthly fee per employee');
  expect(page.draft?.person).toBe(who.actor.id);
  expect(stepOf(page, 'Change in tickets')).toMatchObject({ id: change.id, on: false });
  // The version itself does not have what nobody has saved
  expect((await saved(who, goal))?.body.steps.find((s) => s.id === change.id)?.on).toBe(true);

  await a.recipes.save(who, { goal, note: 'Without the change', seen: page.draft?.at });
  page = await a.recipes.page(who);
  expect(page).toMatchObject({ version: { number: 3, map: 2 }, draft: null, changed: [], fresh: true });
  expect(await fault(a.recipes.save(who, { goal, note: 'Again' }))).toBe('Nothing has changed since the last version.');
  expect(await trail(a.s, who)).toEqual(expect.arrayContaining(['Recipe v1 saved', 'Recipe v3 saved']));

  // One version beside another, and back again. The first one was for another map, so it gets the steps of today
  const old = await a.recipes.version(who, { number: 1, against: 3 });
  expect(old.lines).toContainEqual({ setting: 'Data map', value: 'v1' });
  expect(old.differences).toEqual(
    expect.arrayContaining([
      { setting: 'Data map', before: 'v2', after: 'v1' },
      { setting: 'Monthly fee per employee', before: 'Not there', after: 'On' },
      { setting: 'Change in tickets', before: 'Off', after: 'On' },
    ]),
  );
  expect(await a.recipes.restore(who, { goal, number: 1 })).toEqual({ number: 4 });
  page = await a.cooked(who);
  expect(page.version).toMatchObject({ note: 'Restored from v1', map: 2 });
  expect(stepOf(page, 'Change in tickets').on).toBe(true);
  expect(page.steps.map((s) => s.title)).not.toContain('Monthly fee per employee');
  expect((await a.recipes.versions(who)).versions.map((v) => v.number)).toEqual([4, 3, 2, 1]);
});

it('shows what a step does to real rows, and every fact', async () => {
  const { who, goal, page } = await cooked();
  const spellings = stepOf(page, 'Tidy spellings in industry');
  let shown = await a.show(who, goal, spellings.id);
  expect(shown.changes).toEqual([{ was: 'law', becomes: 'Law', rows: 10 }]);
  expect(shown.offered).toEqual([]);

  // One that is typed wrong only counts once a person has said so, and it can be kept apart again
  const spell = (was: string, becomes: string | null) =>
    a.recipes.change(who, { goal, change: { step: spellings.id, was, becomes } });
  await spell('Technolgy', 'Technology');
  shown = await a.show(who, goal, spellings.id);
  expect(shown.changes).toContainEqual({ was: 'Technolgy', becomes: 'Technology', rows: 10 });
  await spell('law', 'law');
  expect((await a.cooked(who)).changed).toEqual(
    expect.arrayContaining([
      { setting: 'Industry: “Technolgy”', before: 'Not merged', after: 'Becomes “Technology”' },
      { setting: 'Industry: “law”', before: 'Becomes “Law”', after: 'Stays as it is' },
    ]),
  );
  await spell('Technolgy', null);
  // The same as pressing Undo
  await spell('law', null);
  // That is what was saved, so there is no draft any more
  expect((await a.cooked(who)).draft).toBeNull();

  shown = await a.show(who, goal, stepOf(page, 'Tickets in the last 90 days').id);
  expect(shown.rows?.[0]).toMatchObject({
    record_id: expect.stringMatching(/^C-/),
    name: expect.stringMatching(/ Ltd$/),
  });
  expect(shown.facts?.[0]?.label).toBe('Tickets in last 90 days');
  const facts = await a.facts(who, goal);
  expect(facts.records).toBe(56);
  expect(facts.facts.find((f) => f.fact.label === 'Monthly fee')?.known).toBe(56);
  expect(await fault(a.recipes.look(who, { goal, step: 's999', again: false }))).toContain('no longer here');

  // Names of clients go with the recipe they were shown for, and nobody else ever sees them
  const kept = (tenant: Workspace) =>
    a.s.t.db.withTenant(tenant, async (tx) =>
      (await tx.select({ look: schema.recipeAnswers.look }).from(schema.recipeAnswers)).map((r) => r.look).sort(),
    );
  expect(await kept(who)).toEqual(['facts', stepOf(page, 'Tickets in the last 90 days').id, 'steps'].sort());
  expect(await kept((await a.newcomer()).who)).toEqual([]);
});

it('says it when the engine cannot do it, and never works with columns that have gone', async () => {
  const { who, goal, main } = await cooked();
  const upload = await send(
    a.s,
    who,
    'Clients.csv',
    csv(
      HEAD.filter((h) => h !== 'Employees'),
      clients.map((c) => c.filter((_, i) => i !== 3)),
    ),
    2,
  );
  await looked(a.s, who, upload);
  await a.s.sources.replace(who, { id: main.source, upload });
  const page = await settled(a.s, who, main.source);
  await a.s.sources.settle(who, {
    id: main.source,
    change: page.change?.id ?? '',
    tables: (page.change?.tables ?? []).map((t) => ({
      id: t.id,
      missing: t.missing.map((m) => ({ name: m.name, now: null })),
      retyped: [],
      add: [],
    })),
  });
  await settled(a.s, who, main.source);
  const after = await a.cooked(who);
  expect(after.problem).toContain('The tables have changed since the data map was saved.');
  expect(after.steps.length).toBeGreaterThan(0);
  // The map of today brings the steps back in line
  await a.ready(who);
  await a.maps.save(who, { goal, note: 'One column fewer' });
  expect(await a.cooked(who)).toMatchObject({ problem: null, behind: false, version: { number: 2 } });
});

it('says which steps nothing comes of, because the join they need is off', async () => {
  const { who, goal, page } = await cooked();
  const join = stepOf(page, 'Join Tickets');
  await a.recipes.change(who, { goal, change: { step: join.id, on: false } });
  const after = await a.recipes.page(who);
  expect(stepOf(after, 'Tickets in the last 90 days').without).toBe('Join Tickets');
  expect([stepOf(after, 'Join Tickets').without, stepOf(after, 'Monthly fee per employee').without]).toEqual([
    null,
    null,
  ]);
});

it('works on two looks at a time, and forgets the names of clients when something changes', async () => {
  const { who, goal, page } = await cooked();
  const looks = () =>
    a.s.t.db.withTenant(who, (tx) =>
      tx.select().from(schema.recipeAnswers).where(ne(schema.recipeAnswers.look, 'steps')),
    );
  await a.facts(who, goal);
  expect(await looks()).toHaveLength(1);
  // Whoever is third waits, and nothing is written down for them until there is room
  const asked = await Promise.all(page.steps.map((s) => a.recipes.look(who, { goal, step: s.id, again: false })));
  expect(asked.every((l) => l.working)).toBe(true);
  const open = await a.s.t.db.withTenant(who, (tx) =>
    tx.$count(schema.jobs, and(eq(schema.jobs.kind, 'recipe'), inArray(schema.jobs.status, ['waiting', 'running']))),
  );
  expect(open).toBeLessThanOrEqual(2);
  await a.recipes.change(who, { goal, change: { step: stepOf(page, 'Change in tickets').id, on: false } });
  expect(await looks()).toEqual([]);
});
