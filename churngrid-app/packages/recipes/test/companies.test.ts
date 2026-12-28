import { schema } from '@churngrid/db';
import { queueWork } from '@churngrid/enrich';
import { read } from '@churngrid/ledger';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { csv } from '../../maps/test/start.ts';
import { fault, looked, send, settled, type Workspace } from '../../sources/test/start.ts';
import { startRecipes } from './start.ts';

let a: Awaited<ReturnType<typeof startRecipes>>;
beforeAll(async () => {
  a = await startRecipes();
});
afterAll(() => a?.stop());

const HEAD = ['Client ID', 'Company Name', 'Company Number', 'Client Since', 'Monthly Fee', 'Leaving Date'];
const day = (n: number) => String(1 + (n % 28)).padStart(2, '0');
/** Number 9 has none, and a spreadsheet has eaten the zeros of the others. */
const client = (n: number) => [
  `C-${1000 + n}`,
  `Client ${n} Ltd`,
  n === 9 ? null : 4_000_000 + n,
  `2024-01-${day(n)}`,
  100 + n,
  n % 5 ? null : `2025-06-${day(n)}`,
];
const clients = Array.from({ length: 40 }, (_, n) => client(n));
const TITLE = 'Company age and overdue accounts';

async function mapped() {
  const { who, goal } = await a.newcomer();
  const main = await a.add(who, 'Clients', HEAD, clients);
  await a.maps.suggest(who, { goal });
  await a.ready(who);
  await a.maps.save(who, { goal, note: 'First data map' });
  const page = await a.cooked(who);
  const step = page.steps.find((s) => s.title === TITLE);
  if (!step) throw new Error('The step is not suggested');
  return { who, goal, main, step, page };
}
const quiet = async (who: Workspace) => {
  await a.cooked(who);
  await expect
    .poll(
      async () => {
        const { companies } = await a.recipes.page(who);
        return companies !== 'off' && companies.asking;
      },
      { timeout: 30_000 },
    )
    .toBe(false);
};
const asked = () => a.house.asked.map((q) => q.replace(/\?.*/, ''));

it('asks only once somebody has connected it and switched the step on, and then knows every company', async () => {
  const { who, goal, step, page } = await mapped();
  expect(step).toMatchObject({ on: false, group: 'outside' });
  expect(page.companies).toBe('off');
  const change = (on: boolean) => a.recipes.change(who, { goal, change: { step: step.id, on } });
  expect(await fault(change(true))).toBe('Connect Companies House first, under Connections.');

  // Connected, and still nothing about a client leaves before the step is on
  await a.enrich.setCompanies(who, { key: a.house.key });
  await quiet(who);
  expect(asked().filter((q) => !q.includes('00000006'))).toEqual([]);
  a.house.asked.length = 0;
  a.house.companies.set('04000001', {
    created: '2015-06-01',
    accounts: [['2023-12-31', '2024-09-30']],
    next: { due: '2025-09-30', overdue: true },
  });
  await change(true);
  await quiet(who);
  const trail = await a.s.t.db.withTenant(who, (tx) => read(tx));
  expect(trail[0]).toMatchObject({ type: 'connection.changed', text: 'Company facts switched on in the draft recipe' });
  expect(new Set(asked())).toEqual(
    new Set(
      clients.flatMap(([, , number]) =>
        number === null ? [] : [`GET /company/0${number}`, `GET /company/0${number}/filing-history`],
      ),
    ),
  );
  const { records, facts } = await a.facts(who, goal);
  const about = (key: string) => facts.find((f) => f.fact.key === key);
  expect([about('company:age')?.known, about('company:overdue')?.known]).toEqual([records - 1, records - 1]);
  const shown = await a.show(who, goal, step.id);
  expect(JSON.stringify(shown)).toContain('Client 1 Ltd');

  // Switched off over here: the answers go, and what was shown is not shown again
  await a.enrich.dropCompanies(who);
  expect((await a.recipes.page(who)).companies).toBe('off');
  const after = await a.facts(who, goal);
  expect(after.facts.find((f) => f.fact.key === 'company:age')?.known ?? 0).toBe(0);
});

it('asks about clients that are only in an older copy too, or "unknown" would say who has left', async () => {
  const { who, goal, main, step } = await mapped();
  // Nine are taken out of the list, as some firms do when a client leaves, and one comes
  await a.s.t.asAdmin(
    (admin) => admin`update churngrid.snapshots set taken_at = taken_at - interval '40 days'
      where org_id = ${who.orgId}`,
  );
  const upload = await send(a.s, who, 'Clients.csv', csv(HEAD, [...clients.slice(9), client(77)]), 2);
  await looked(a.s, who, upload);
  await a.s.sources.replace(who, { id: main.source, upload });
  await settled(a.s, who, main.source);
  await a.cooked(who);
  await a.enrich.setCompanies(who, { key: a.house.key });
  await a.recipes.change(who, { goal, change: { step: step.id, on: true } });
  await quiet(who);
  const known = await a.s.t.db.withTenant(who, (tx) => tx.select().from(schema.companyAnswers));
  // Everybody but the one without a number
  expect(known.map((k) => k.number)).toHaveLength(40);
  expect(known.map((k) => k.number)).toEqual(expect.arrayContaining(['04000000', '04000008', '04000077']));

  // Nothing is asked twice
  a.house.asked.length = 0;
  await a.s.t.db.withTenant(who, (tx) => queueWork(tx, who, 'companies'));
  await quiet(who);
  expect(asked()).toEqual([]);
});
