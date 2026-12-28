import { afterAll, beforeAll, expect, it } from 'vitest';
import { fault } from '../../sources/test/start.ts';
import { clients, HEAD } from './clients.ts';
import { startModels } from './start.ts';

let a: Awaited<ReturnType<typeof startModels>>;
beforeAll(async () => {
  a = await startModels();
});
afterAll(() => a?.stop());

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

it('waits for Jev before it checks or trains, and not once the money is spent', async () => {
  const { who, goal } = await a.newcomer();
  const rows = clients();
  await a.add(who, 'Clients', HEAD, rows);
  const id = HEAD[0] ?? '';
  const { table } = await a.add(
    who,
    'Tickets',
    ['Ticket No', id, 'Opened', 'Notes'],
    rows.map((row, n) => [`T-${n}`, row[0], daysAgo(5 + n * 2), `Ticket ${n} about a slow server`]),
  );
  await a.maps.suggest(who, { goal });
  await a.ready(who);
  await a.maps.save(who, { goal, note: 'First data map' });
  expect((await a.checked(who, goal)).jev).toBeNull();
  await a.enrich.setJev(who, { key: a.jev.key, limit: 1 });
  // It is busy after the first few
  a.jev.allows = 10;
  await a.recipes.change(who, {
    goal,
    change: {
      add: {
        table,
        column: 'Notes',
        name: 'Sounds unhappy',
        ask: 'yes_no',
        question: 'Does the client sound unhappy?',
        choices: [],
      },
    },
  });
  await a.cooked(who);
  const page = await a.recipes.page(who);
  await a.recipes.save(who, { goal, note: 'Asks Jev', seen: page.draft?.at ?? null });
  await expect
    .poll(async () => (await a.models.page(who)).jev, { timeout: 30_000 })
    .toMatchObject({ asking: true, left: rows.length - 10 });
  await a.models.check(who, { goal, again: false });
  expect(await a.models.page(who)).toMatchObject({ fresh: false, checking: false });
  expect(await fault(a.models.train(who, { goal, methods: ['logistic_regression'], note: '' }))).toBe(
    'ChurnGrid is still asking Jev. Wait until it is done.',
  );

  // Switched off: what is there is not used any more, and nobody waits
  await a.enrich.dropJev(who);
  const { jev, problem } = await a.checked(who, goal);
  expect([jev, problem]).toEqual(['off', null]);
});
