import { afterAll, beforeAll, expect, it } from 'vitest';
import { fault } from '../../sources/test/start.ts';
import { clients, HEAD } from './clients.ts';
import { startModels } from './start.ts';

let a: Awaited<ReturnType<typeof startModels>>;
beforeAll(async () => {
  a = await startModels();
});
afterAll(() => a?.stop());

it('does not check or train while Companies House is being asked, and then learns from its answers', async () => {
  const { who, goal } = await a.newcomer();
  await a.add(
    who,
    'Clients',
    [...HEAD, 'Company Number'],
    clients().map((row, n) => [...row, 5_000_000 + n]),
  );
  await a.maps.suggest(who, { goal });
  await a.ready(who);
  await a.maps.save(who, { goal, note: 'First data map' });
  const before = await a.checked(who, goal);
  expect(before.companies).toBeNull();

  await a.enrich.setCompanies(who, { key: a.house.key });
  // Its limit is reached before everybody has been asked about
  a.house.allows = 40;
  const step = (await a.recipes.page(who)).steps.find((s) => s.kind === 'companies');
  await a.recipes.change(who, { goal, change: { step: step?.id ?? '', on: true } });
  await a.cooked(who);
  // A draft is nobody's business here
  expect((await a.models.page(who)).companies).toBeNull();
  const page = await a.recipes.page(who);
  await a.recipes.save(who, { goal, note: 'Asks Companies House', seen: page.draft?.at ?? null });
  await expect
    .poll(async () => (await a.models.page(who)).companies, { timeout: 30_000 })
    .toMatchObject({ asking: true, left: clients().length - 20 });
  await a.models.check(who, { goal, again: false });
  expect(await a.models.page(who)).toMatchObject({ fresh: false, checking: false });
  expect(await fault(a.models.train(who, { goal, methods: ['logistic_regression'], note: '' }))).toBe(
    'ChurnGrid is still asking Companies House. Wait until it is done.',
  );

  a.house.allows = Number.POSITIVE_INFINITY;
  const go = () =>
    a.s.t.asAdmin(async (admin) => {
      await admin`update churngrid.outside_services set rest_until = null where org_id = ${who.orgId}`;
      await admin`update churngrid.jobs set run_after = now() where status = 'waiting' and org_id = ${who.orgId}`;
    });
  await expect
    .poll(
      async () => {
        await go();
        const { companies } = await a.models.page(who);
        return companies !== null && companies !== 'off' && companies.asking;
      },
      { timeout: 60_000, interval: 500 },
    )
    .toBe(false);
  await a.checked(who, goal);

  // Nobody has to be asked to go on without it
  await a.enrich.dropCompanies(who);
  expect(await a.models.page(who)).toMatchObject({ companies: 'off', fresh: false });
});
