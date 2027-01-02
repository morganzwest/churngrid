import { type DataMap, newId, type Recipe, type Step } from '@churngrid/contract';
import { expect, test } from 'vitest';
import { apply, merge, undecided } from '../src/merge.ts';
import { inWords, titleOf } from '../src/words.ts';

const [clients, tickets, calls] = [newId('table'), newId('table'), newId('table')];
const mapOf = (tables: string[], use: 'use' | 'show' = 'use'): DataMap => ({
  main: clients,
  id: 'ID',
  name: null,
  owner: null,
  start: null,
  term: null,
  money: null,
  outcome: { kind: 'date', column: 'Left', at: null },
  columns: [{ name: 'Industry', use }],
  joins: tables.map((table) => ({ table, by: 'id', column: 'ID', main: 'ID', date: 'Day', single: false, on: true })),
});
const map = mapOf([tickets, calls]);
/** As it was suggested, and what a person decided about some of them. */
const spellings = (id: string, pairs: Record<string, string>, own: Record<string, string> = {}): Step => ({
  id,
  on: true,
  kind: 'spellings',
  column: 'Industry',
  fix: Object.entries({ ...pairs, ...own }).map(([was, becomes]) => ({ was, becomes, suggested: pairs[was] ?? null })),
});
const count = (id: string, table: string, on = true): Step => ({ id, on, kind: 'count', table, days: 90 });
const pairs = (recipe: Recipe | null) =>
  Object.fromEntries(
    (recipe?.steps ?? []).flatMap((s) => (s.kind === 'spellings' ? s.fix : [])).map((f) => [f.was, f.becomes]),
  );

test('a new suggestion keeps what a person had decided', () => {
  const before = {
    steps: [
      { id: 's1', on: false, kind: 'dedupe' },
      count('s2', tickets, false),
      spellings('s3', { it: 'IT', law: 'Law' }, { Teck: 'IT', law: 'law' }),
      { id: 's7', on: true, kind: 'mean', table: calls, column: 'Minutes', days: 90 },
      {
        id: 'q1',
        on: true,
        kind: 'jev',
        table: tickets,
        column: 'Notes',
        name: 'Unhappy',
        ask: 'yes_no',
        question: 'Is it?',
        choices: [],
        model: 'made-up',
        days: 90,
      },
    ],
  } satisfies Recipe;
  const suggested = {
    steps: [
      { id: 's1', on: true, kind: 'dedupe' },
      { id: 's2', on: true, kind: 'blanks' },
      spellings('s3', { it: 'IT', law: 'Law', LAW: 'Law' }),
      count('s4', tickets),
      count('s5', calls),
    ],
  } satisfies Recipe;
  const now = merge(before, suggested, map);
  // The same steps by the same number, and new ones never by one that was used before
  expect(now.steps.map((s) => [s.id, s.kind, s.on])).toEqual([
    ['s1', 'dedupe', false],
    ['s8', 'blanks', true],
    ['s3', 'spellings', true],
    ['s2', 'count', false],
    ['s9', 'count', true],
    ['q1', 'jev', true],
  ]);
  // One that was added by hand, one that was kept apart, and one that is new
  expect(pairs(now)).toEqual({ it: 'IT', Teck: 'IT', law: 'law', LAW: 'Law' });
  // A question about a table that is not joined any more has nothing to read
  expect(merge(before, suggested, mapOf([calls])).steps.map((s) => s.kind)).not.toContain('jev');
  expect(merge({ steps: [] }, suggested, map).steps.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4', 's5']);
});

test('a step from before there was a setting for it gets the one that is suggested, and stays off', () => {
  const late = { id: 's2', on: false, kind: 'late', table: tickets, due: 'Due', paid: 'Paid on', days: 180 } as const;
  const now = merge({ steps: [late] }, { steps: [{ ...late, id: 's1', on: true, status: 'Status' }] }, map);
  expect(now.steps).toEqual([{ ...late, status: 'Status' }]);
  // Two versions that differ in nothing else do not read the same
  const names = new Map([[tickets, 'Invoices']]);
  const [, step, ...more] = inWords(now, 1, names);
  expect([step]).toEqual(inWords({ steps: [late] }, 1, names).slice(1));
  expect(more).toEqual([
    { setting: 'Average days late on invoices: paid without a day', value: 'Left out, by status' },
  ]);
});

const from = (before: Step[], suggested: Step[], given = map) => merge({ steps: before }, { steps: suggested }, given);

test('what was kept apart stays apart, also when it has become the most frequent spelling', () => {
  const before = spellings('s1', { retail: 'Retail', RETAIL: 'Retail' }, { retail: 'retail' });
  const now = from([before], [spellings('s1', { Retail: 'retail', RETAIL: 'retail' })]);
  expect(pairs(now)).toEqual({ retail: 'retail', RETAIL: 'Retail' });
});

test('whichever was decided first, a merged spelling does not end in one that was kept apart', () => {
  const fix = [
    { was: 'Retaill', becomes: 'Retail', suggested: null },
    { was: 'retail', becomes: 'retail', suggested: 'Retail' },
  ];
  const suggested = spellings('s1', { Retail: 'retail', RETAIL: 'retail' });
  for (const own of [fix, fix.toReversed()])
    expect(pairs(from([{ id: 's1', on: true, kind: 'spellings', column: 'Industry', fix: own }], [suggested]))).toEqual(
      {
        retail: 'retail',
        RETAIL: 'Retail',
        Retaill: 'Retail',
      },
    );
});

test('what went along with a merged spelling comes back with it', () => {
  const start = { steps: [spellings('s1', { tech: 'Tech', teck: 'Teck' })] };
  const merged = apply(start, { step: 's1', was: 'Teck', becomes: 'Tech' }) as Recipe;
  expect(pairs(merged)).toEqual({ tech: 'Tech', teck: 'Tech', Teck: 'Tech' });
  const apart = apply(merged, { step: 's1', was: 'Teck', becomes: 'Teck' }) as Recipe;
  expect(pairs(apart)).toEqual({ tech: 'Tech', teck: 'Teck', Teck: 'Teck' });
  expect(pairs(apply(apart, { step: 's1', was: 'Teck', becomes: null }))).toEqual({ tech: 'Tech', teck: 'Teck' });
});

test('what a person merged wins over a new suggestion, and nothing is lost when there is none', () => {
  const before = spellings('s1', { law: 'Law' }, { Retial: 'Retail' });
  expect(pairs(from([before], [spellings('s1', { Retial: 'RETIAL' })]))).toEqual({ Retial: 'Retail' });
  // The other way round now, so it goes along with the rest
  expect(pairs(from([before], [spellings('s1', { Retail: 'retail' })]))).toEqual({
    Retail: 'retail',
    Retial: 'retail',
  });
  // The newest copy has nothing to tidy
  const dates: Step = { id: 's1', on: true, kind: 'dates' };
  const blanks: Step = { id: 's2', on: true, kind: 'blanks' };
  const kept = from([before], [dates, blanks]);
  expect(kept.steps.map((s) => s.kind)).toEqual(['dates', 'spellings', 'blanks']);
  expect(pairs(kept)).toEqual({ Retial: 'Retail' });
  expect(from([before], [dates], mapOf([], 'show')).steps.map((s) => s.kind)).toEqual(['dates']);
  expect(from([spellings('s1', { law: 'Law' })], [dates]).steps.map((s) => s.kind)).toEqual(['dates']);
});

test('an old version comes back with its own decisions, and not with those made since', () => {
  const old = spellings('s1', { retail: 'Retail', law: 'Law' }, { law: 'law' });
  const today = { steps: [spellings('s1', { retail: 'Retail', law: 'Law' }, { retail: 'retail', Retial: 'Retail' })] };
  expect(pairs(merge({ steps: [old] }, undecided(today), map))).toEqual({ retail: 'Retail', law: 'law' });
});

test('decisions come first when there is no room for every spelling', () => {
  const many = (from: number) => Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`a${from + i}`, 'A']));
  const now = pairs(from([spellings('s1', many(0), { Retial: 'Retail' })], [spellings('s1', many(500))]));
  expect(Object.keys(now)).toHaveLength(1000);
  expect(now).toMatchObject({ Retial: 'Retail' });
});

test('no spelling is left half way, whichever way round they are merged', () => {
  const change = (recipe: Recipe | null, was: string, becomes: string | null) =>
    apply(recipe as Recipe, { step: 's1', was, becomes });
  const start = { steps: [spellings('s1', { it: 'IT', Tech: 'IT' })] };
  // What had become it goes along
  expect(pairs(change(start, 'IT', 'Technology'))).toEqual({ it: 'Technology', Tech: 'Technology', IT: 'Technology' });
  // And it ends where the other one ends
  expect(pairs(change(start, 'Teck', 'Tech'))).toEqual({ it: 'IT', Tech: 'IT', Teck: 'IT' });
  // Round the other way: the newer decision counts
  expect(pairs(change(start, 'IT', 'Tech'))).toEqual({ it: 'Tech', IT: 'Tech' });
  const apart = change(start, 'Tech', 'Tech');
  expect(pairs(apart)).toEqual({ it: 'IT', Tech: 'Tech' });
  // Undone, it is what was suggested again. What nobody suggested goes away
  expect(pairs(change(apart, 'Tech', null))).toEqual({ it: 'IT', Tech: 'IT' });
  expect(pairs(change(change(start, 'Teck', 'IT'), 'Teck', null))).toEqual({ it: 'IT', Tech: 'IT' });
  expect(apply(start, { step: 's9', on: false })).toBeNull();
  // There is nothing to switch
  expect(apply({ steps: [{ id: 's1', on: true, kind: 'blanks' }] }, { step: 's1', on: false })).toBeNull();
  expect(apply({ steps: [count('s1', tickets)] }, { step: 's1', was: 'a', becomes: 'b' })).toBeNull();
});

test('a recipe reads line by line, with the names the engine gives its steps', () => {
  const names = new Map([
    [tickets, 'Tickets'],
    [calls, 'Calls'],
  ]);
  const mean = (id: string, table: string): Step => ({
    id,
    on: true,
    kind: 'mean',
    table,
    column: 'handling_minutes',
    days: 90,
  });
  const steps = [
    spellings('s1', { it: 'IT', law: 'Law' }, { law: 'law' }),
    count('s2', tickets, false),
    mean('s3', tickets),
    mean('s4', calls),
    { id: 's5', on: true, kind: 'lookup', table: calls, column: 'Region' } satisfies Step,
  ];
  expect(inWords({ steps }, 3, names)).toEqual([
    { setting: 'Data map', value: 'v3' },
    { setting: 'Tidy spellings in industry', value: 'On' },
    { setting: 'Industry: “it”', value: 'Becomes “IT”' },
    { setting: 'Industry: “law”', value: 'Stays as it is' },
    { setting: 'Tickets in the last 90 days', value: 'Off' },
    { setting: 'Average handling minutes in tickets', value: 'On' },
    { setting: 'Average handling minutes in calls', value: 'On' },
    { setting: 'Region, from Calls', value: 'On' },
  ]);
  expect(titleOf({ id: 's1', on: true, kind: 'ratio', over: 'monthlyFee', under: 'number_of_employees' }, names)).toBe(
    'Monthly fee per employee',
  );
  expect(titleOf({ id: 's1', on: true, kind: 'since', table: tickets }, names)).toBe('Days since last ticket');
  expect(titleOf({ id: 's1', on: true, kind: 'join', table: newId('table') }, names)).toBe(
    'Join A table that has gone',
  );
});
