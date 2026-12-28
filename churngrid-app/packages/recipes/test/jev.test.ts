import { newId } from '@churngrid/contract';
import { schema } from '@churngrid/db';
import { JEV_MODEL, POUNDS_PER_TOKEN } from '@churngrid/enrich';
import { read } from '@churngrid/ledger';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { csv } from '../../maps/test/start.ts';
import { fault, looked, send, settled, type Workspace } from '../../sources/test/start.ts';
import { allWork, type NewQuestion } from '../src/index.ts';
import { startRecipes } from './start.ts';

let a: Awaited<ReturnType<typeof startRecipes>>;
/** The tables whose facts were said to have changed, one list each time. */
const changed: Record<string, string[][]> = {};
beforeAll(async () => {
  a = await startRecipes((o) =>
    allWork(o, async (_, { workspaceId }, tables) => {
      changed[workspaceId] = [...(changed[workspaceId] ?? []), tables];
    }),
  );
});
afterAll(() => a?.stop());
beforeEach(() => {
  a.jev.asked.length = 0;
});

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
const clients = Array.from({ length: 40 }, (_, n) => [
  `C-${1000 + n}`,
  `Tidewell ${n} Ltd`,
  `2024-01-${String(1 + (n % 28)).padStart(2, '0')}`,
  100 + n,
  n % 5 ? null : daysAgo(200 + n),
  'Oluwaseun Adeyemi',
]);
/** One from each client this month, and older ones, so that the table can speak for the days before. */
const tickets = [
  ...Array.from({ length: 40 }, (_, n) => [
    `T-${n}`,
    `C-${1000 + n}`,
    daysAgo(3 + (n % 20)),
    n === 1 ? 'Tidewell 1 Ltd is waiting for a call. Ring 020 7946 0123' : `Ticket ${n}, all is well`,
  ]),
  ...Array.from({ length: 20 }, (_, n) => [`T-9${n}`, `C-${1000 + n}`, daysAgo(400 + n * 7), 'An old one']),
];
async function mapped() {
  const { who, goal } = await a.newcomer();
  await a.add(
    who,
    'Clients',
    ['Client ID', 'Company Name', 'Client Since', 'Monthly Fee', 'Leaving Date', 'Account Manager'],
    clients,
  );
  const { source, table } = await a.add(who, 'Tickets', ['Ticket No', 'Client ID', 'Opened', 'Ticket Notes'], tickets);
  await a.maps.suggest(who, { goal });
  await a.ready(who);
  await a.maps.save(who, { goal, note: 'First data map' });
  await a.cooked(who);
  const question: NewQuestion = {
    table,
    column: 'Ticket Notes',
    name: 'Sounds unhappy',
    ask: 'yes_no',
    question: 'Does the client sound unhappy?',
    choices: [],
  };
  return { who, goal, source, question };
}
const quiet = async (who: Workspace) => {
  await a.cooked(who);
  await expect
    .poll(
      async () => {
        const { jev } = await a.recipes.page(who);
        return jev !== 'off' && jev.asking;
      },
      { timeout: 30_000 },
    )
    .toBe(false);
};
/** A new copy of the tickets, with these beside the ones that were there. */
async function arrives(who: Workspace, source: string, notes: string[]) {
  const all = [...tickets, ...notes.map((note, n) => [`T-77${n}`, 'C-1002', daysAgo(1), note])];
  const upload = await send(a.s, who, 'Tickets.csv', csv(['Ticket No', 'Client ID', 'Opened', 'Ticket Notes'], all), 2);
  await looked(a.s, who, upload);
  await a.s.sources.replace(who, { id: source, upload });
  await settled(a.s, who, source);
}
const sent = () => a.jev.asked.map((q) => q.state.note);
const trail = (who: Workspace) => a.s.t.db.withTenant(who, (tx) => read(tx));

it('tries a question on a few notes, asks about all once it is added, and makes a fact of the answers', async () => {
  const { who, goal, question, source } = await mapped();
  const page = await a.recipes.page(who);
  expect([page.jev, page.texts]).toEqual([
    'off',
    [{ table: question.table, column: 'Ticket Notes', name: 'Ticket Notes in tickets' }],
  ]);
  const add = (q = question) => a.recipes.change(who, { goal, change: { add: q } });
  expect(await fault(add())).toBe('Allow Jev first, under Connections.');
  expect(await fault(a.recipes.try(who, { goal, question }))).toBe('Allow Jev first, under Connections.');
  await a.enrich.setJev(who, { key: a.jev.key, limit: 20 });
  await quiet(who);
  expect(sent()).toEqual([]);

  // Five notes, the same ones each time, and nothing of the recipe has changed
  const tried = await a.recipes.try(who, { goal, question });
  expect(tried).toMatchObject({ stop: null, notes: 41 });
  expect(tried.shown).toHaveLength(5);
  expect(tried.shown.every((s) => s.answer)).toBe(true);
  expect(tried.pounds).toBeGreaterThan(41 * 100 * POUNDS_PER_TOKEN);
  expect(tried.pounds).toBeLessThan(0.01);
  expect(await a.recipes.try(who, { goal, question })).toEqual(tried);
  expect(sent()).toHaveLength(5);
  expect((await a.recipes.page(who)).draft).toBeNull();
  expect((await trail(who))[0]).toMatchObject({
    type: 'jev.question',
    text: 'Question for Jev tried on a few notes',
  });

  changed[who.workspaceId] = [];
  await add();
  await quiet(who);
  // Whoever keeps scores hears of the answers
  expect(changed[who.workspaceId]).toEqual([[question.table]]);
  // Each different text once. What the tables call a person or a company is masked
  expect(sent()).toHaveLength(41);
  expect(new Set(sent()).size).toBe(41);
  expect(sent()).toContain('[name] Ltd is waiting for a call. Ring [phone]');
  expect(a.jev.asked[0]?.model).toBe(JEV_MODEL);
  expect((await trail(who))[0]).toMatchObject({
    type: 'jev.question',
    text: 'Question for Jev added, in the draft recipe',
  });
  const now = await a.recipes.page(who);
  const step = now.steps.find((s) => s.kind === 'jev');
  expect(step).toMatchObject({ on: true, group: 'jev', title: 'Sounds unhappy' });
  expect(now.changed).toEqual([
    { setting: 'Sounds unhappy', before: 'Not there', after: 'On: Does the client sound unhappy?' },
  ]);
  const { facts, rows, records } = await a.facts(who, goal);
  const at = facts.findIndex((f) => f.fact.label === 'Sounds unhappy (share of notes)');
  expect(facts[at]?.known).toBe(records);
  expect(rows.map((r) => [r.record_id, r.values[at]])).toContainEqual(['C-1001', 1]);
  expect(rows.filter((r) => r.values[at] === 1)).toHaveLength(1);

  // The same question or name again would only cost twice
  expect(await fault(add())).toBe('This question is in the recipe already.');
  expect(await fault(add({ ...question, question: 'Is the client angry?' }))).toBe(
    '“Sounds unhappy” is in the recipe already. To ask it about other text, write your own question and give it another name.',
  );
  expect(await fault(add({ ...question, name: 'Mood' }))).toBe('This question is in the recipe already.');
  expect(await fault(add({ ...question, name: 'Mood', column: 'Client ID' }))).toBe(
    'This column has no text that Jev can read.',
  );
  expect(await fault(add({ ...question, name: 'Mood', question: 'Will they leave?' }))).toBe(
    'Ask what the note says. ChurnGrid works out what may happen.',
  );

  // A new copy with one new note
  a.jev.asked.length = 0;
  await arrives(who, source, ['Slow again']);
  await expect.poll(sent, { timeout: 30_000 }).toEqual(['Slow again']);
  await quiet(who);

  // Taken out again
  const drop = () => a.recipes.change(who, { goal, change: { step: step?.id ?? '', remove: true } });
  const saved = async (note: string) => {
    await a.recipes.save(who, { goal, note, seen: (await a.recipes.page(who)).draft?.at ?? null });
    return (await a.recipes.page(who)).version?.number ?? 0;
  };
  await drop();
  await a.cooked(who);
  expect((await trail(who))[0]?.text).toBe('Question for Jev removed, in the draft recipe');
  expect(await a.recipes.page(who)).toMatchObject({ draft: null, changed: [] });

  // A version that is live and learned from its answers needs those about new notes too
  await add();
  const recipeNumber = await saved('Asks Jev');
  const made = { orgId: who.orgId, workspaceId: who.workspaceId, goalId: goal };
  const datasetId = newId('dataset');
  await a.s.t.db.withTenant(who, async (tx) => {
    const numbers = { questionNumber: 1, mapNumber: 1, recipeNumber };
    await tx.insert(schema.datasets).values({ id: datasetId, ...made, ...numbers, copies: [], result: {} });
    const result = { methods: [{ quality: 'good' }] };
    const model = { number: 1, note: '', person: who.actor.id, result, stage: 'live' as const };
    await tx.insert(schema.modelVersions).values({ id: newId('modelVersion'), ...made, datasetId, ...model });
  });
  await drop();
  await saved('Asks nothing');
  await quiet(who);
  a.jev.asked.length = 0;
  await arrives(who, source, ['Slow again', 'Still slow']);
  await expect.poll(sent, { timeout: 30_000 }).toEqual(['Still slow']);
});

it('sends nothing from a table that the recipe does not join, or that is only in a draft of a map', async () => {
  const { who, goal, question } = await mapped();
  await a.enrich.setJev(who, { key: a.jev.key, limit: 20 });
  const join = (await a.recipes.page(who)).steps.find((s) => s.title === 'Join Tickets');
  const change = (on: boolean) => a.recipes.change(who, { goal, change: { step: join?.id ?? '', on } });
  await change(false);
  await a.recipes.change(who, { goal, change: { add: question } });
  await quiet(who);
  expect(sent()).toEqual([]);
  expect((await a.recipes.page(who)).steps.find((s) => s.kind === 'jev')?.without).toBe('Join Tickets');
  await change(true);
  await quiet(who);
  expect(sent()).toHaveLength(41);
});
