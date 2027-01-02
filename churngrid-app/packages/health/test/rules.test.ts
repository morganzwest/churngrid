import type { DataMap, Join, Recipe, Step } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { joinedOf } from '../src/joined.ts';
import { evenly, leaning, weightOf } from '../src/leaning.ts';
import {
  type HealthSource,
  type HealthTable,
  ideasFor,
  inOrder,
  type Looked,
  lookedAt,
  problemsOf,
} from '../src/problems.ts';

const NOW = new Date('2026-06-15T09:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const crm: HealthSource = {
  id: 's1',
  kind: 'postgres',
  name: 'CRM',
  status: 'ok',
  problem: null,
  syncedAt: ago(0),
  every: 'day',
};
const desk: HealthSource = { ...crm, id: 's2', name: 'Service desk' };
const column = (name: string, blank = 0, last?: string): HealthTable['columns'][number] => ({
  ...{ name, blank, last },
  type: 'text',
});
const firms: HealthTable = {
  ...{ id: 'firms', label: 'Clients', source: 's1', rows: 100, misfits: [], alike: 0 },
  columns: [column('ID'), column('Seats'), column('Sector'), column('Joined')],
};
const calls: HealthTable = {
  ...{ id: 'calls', label: 'Calls', source: 's2', rows: 400, misfits: [], alike: 0 },
  columns: [column('Client'), column('Day', 0, '2026-06-10'), column('Hours')],
};
const join = { table: 'calls', column: 'Client', main: 'ID', by: 'id', date: 'Day', on: true } as Join;
const map = {
  ...{ main: 'firms', id: 'ID', name: null, owner: null, start: 'Joined', term: null, money: null },
  outcome: { kind: 'date', column: 'Left' },
  columns: [
    { name: 'ID', use: 'role' },
    { name: 'Seats', use: 'use' },
    { name: 'Sector', use: 'use' },
  ],
  joins: [join],
} as unknown as DataMap;
const step = (kind: string, more = {}) => ({ id: kind, on: true, kind, ...more }) as unknown as Step;
const recipe: Recipe = {
  steps: [
    ...[step('dedupe'), step('tenure'), step('join', { table: 'calls' })],
    step('count', { table: 'calls', days: 90 }),
  ],
};
const fact = (key: string, more: { column?: string; step?: string }) => ({
  ...{ key, table: more.column ? 'firms' : null, column: more.column ?? null, step: more.step ?? null },
});
/** Seats carries most of it, and the number of calls the rest. */
const leans = leaning(
  [fact('a', { column: 'Seats' }), fact('b', { column: 'Sector' }), fact('c', { step: 'count' })],
  [
    { fact: 'a', points: 6 },
    { fact: 'c', points: 2 },
  ],
  recipe,
  map,
);
const look = (o: Partial<Looked> = {}) =>
  inOrder(
    problemsOf({
      ...{ now: NOW, question: { noun: 'client', nouns: 'clients' }, map, number: 2, guessed: false },
      ...{ dedupes: true, leans, lost: [] },
      ...{ tables: [firms, calls], sources: [crm, desk] },
      joined: new Map([['calls', { rows: 400, found: 400, waiting: null }]]),
      seen: { active: 80, blank: new Map(), repeated: [] },
      ...o,
    }),
  );

describe('what the scores lean on', () => {
  it('goes by how far each fact pushes them', () => {
    expect([weightOf(leans, 'firms', 'Seats'), weightOf(leans, 'firms', 'Sector')]).toEqual([0.75, 0]);
    expect(weightOf(leans, 'calls')).toBe(0.25);
  });
  it('counts each fact the same before there is a version', () => {
    const off = { ...step('since', { table: 'calls' }), on: false };
    const even = evenly(map, { steps: [...recipe.steps, off] }, firms.columns);
    expect(even).toHaveLength(4);
    expect(weightOf(even, 'firms', 'Joined')).toBe(0.25);
    expect(weightOf(even, 'firms')).toBe(0.75);
    // Seats, sector and the calls, as long as there is no recipe
    expect(weightOf(evenly(map, null, firms.columns), 'calls')).toBeCloseTo(1 / 3);
    // Nor out of one that the recipe does not join
    const without = recipe.steps.map((s) => (s.kind === 'join' ? { ...s, on: false } : s));
    expect(weightOf(evenly(map, { steps: without }, firms.columns), 'calls')).toBe(0);
    // Which bills are paid can be said by a column of its own, which a recipe from before has not
    const late = (more = {}) => [...recipe.steps, step('late', { table: 'calls', due: 'Day', paid: 'Hours', ...more })];
    const by = (steps: Step[]) => weightOf(evenly(map, { steps }, firms.columns), 'calls', 'State');
    expect([by(late()), by(late({ status: null })), by(late({ status: 'State' }))]).toEqual([0, 0, 0.2]);
    // No fact comes out of a table that is not joined, or straight out of a date
    const apart = { ...map, joins: [{ ...join, on: false }] };
    const dated = firms.columns.map((c) => (c.name === 'Sector' ? { ...c, type: 'date' as const } : c));
    expect(evenly(apart, recipe, dated).map((l) => l.from[0]?.column)).toEqual(['Seats', 'Joined']);
  });
});

describe('what is wrong with the data', () => {
  it('is nothing when everything is as it should be', () => {
    expect(look()).toEqual([]);
  });
  it.each<[string, Partial<Looked>, object]>([
    [
      'a source whose columns changed',
      { sources: [crm, { ...desk, status: 'changed', syncedAt: ago(3) }] },
      {
        ...{
          kind: 'stopped',
          title: 'Service desk has stopped',
          page: 'sources/s2',
          button: 'See what changed',
          weight: 0.25,
        },
        text: 'Its columns have changed, and somebody has to say what happened to them. ChurnGrid uses the copy from 12 Jun 2026.',
      },
    ],
    [
      'a source that failed',
      { sources: [{ ...crm, status: 'failed', problem: { title: 'The password is wrong', detail: '' } as never }] },
      {
        ...{ kind: 'stopped', title: 'The last sync of CRM failed', page: 'sources/s1', weight: 0.75 },
        text: 'The password is wrong. ChurnGrid uses the copy from 15 Jun 2026.',
      },
    ],
    [
      'a source that is late',
      { sources: [{ ...crm, syncedAt: ago(2) }, desk] },
      {
        kind: 'late',
        title: 'CRM was last copied 2 days ago',
        text: 'It should sync every day. Open the source and press “Sync now”.',
      },
    ],
    [
      'a source that should sync every hour',
      { sources: [{ ...crm, every: 'hour', syncedAt: ago(1) }, desk] },
      { title: 'CRM was last copied 1 day ago' },
    ],
    [
      'a file that is old',
      { sources: [{ ...crm, kind: 'file', every: 'hand', syncedAt: ago(50) }, desk] },
      { title: 'CRM was last copied 50 days ago', text: 'Replace the file with a newer one.' },
    ],
    [
      'a table with nothing new',
      { tables: [firms, { ...calls, columns: [column('Day', 0, '2026-04-30')] }] },
      { kind: 'late', title: 'Nothing new in Calls since 30 Apr 2026', page: 'sources/s2' },
    ],
    [
      'rows of nobody',
      { joined: new Map([['calls', { rows: 400, found: 399, waiting: null }]]) },
      {
        ...{ kind: 'unmatched', title: '1 row in Calls has no client', page: 'map', button: 'Open the data map' },
        text: '“Client” is blank there, is not in “ID” of Clients, or belongs to more than one client. Correct it where the data is kept, or choose another column.',
      },
    ],
    [
      'names that nobody is like',
      { joined: new Map([['calls', { rows: 400, found: 300, waiting: 0 }]]) },
      { kind: 'unmatched', title: '100 rows in Calls have no client', page: 'map' },
    ],
    [
      'rows without a date',
      { tables: [firms, { ...calls, columns: [column('Day', 9, '2026-06-10')] }] },
      { kind: 'blank', title: '“Day” is blank on 9 rows of Calls', page: 'sources/s2', weight: 0.25 },
    ],
    [
      'a leaving date that cannot be read',
      { tables: [{ ...firms, misfits: [{ column: 'Left', count: 30 }] }, calls] },
      { kind: 'unread', title: '“Left” cannot be read on 30 rows of Clients', weight: 1, help: 'most', list: null },
    ],
    [
      'rows that were left out because of their ID',
      { tables: [{ ...firms, alike: 2 }, calls] },
      {
        kind: 'left out',
        title: '2 rows of Clients were left out',
        page: 'privacy',
        button: 'Open Privacy',
        list: null,
      },
    ],
    [
      'a column that has gone',
      { lost: [{ label: 'Clients', column: 'Seats', page: 'map', stops: true }] },
      {
        ...{ kind: 'gone', title: '“Seats” is no longer in Clients', button: 'Open the data map', help: 'most' },
        text: 'The data map uses it. Nobody can be scored until somebody chooses something else there, saves it and trains another version.',
      },
    ],
    [
      'a column that only a step of the newest recipe needs',
      { lost: [{ label: 'Calls', column: 'Hours', page: 'recipe', stops: false }] },
      {
        ...{ title: '“Hours” is no longer in Calls', page: 'recipe', button: 'Open the recipe' },
        text: 'A step of the recipe uses it. No version can be trained until somebody changes that step and saves it.',
      },
    ],
    [
      'a main table that has gone, which only the live version uses',
      { map: null, tables: [], lost: [{ label: 'Clients', column: null, page: 'train', stops: true }] },
      { kind: 'gone', title: 'Clients is no longer here', page: 'train' },
    ],
    [
      'names that wait',
      { joined: new Map([['calls', { rows: 400, found: 300, waiting: 12 }]]) },
      { kind: 'unmatched', title: '12 names in Calls wait for approval', page: 'map', button: 'Open the data map' },
    ],
    [
      'names that somebody has decided about since',
      { joined: new Map([['calls', { rows: 400, found: 300, waiting: 12, newest: { found: 380, waiting: 3 } }]]) },
      { kind: 'unmatched', title: 'The live version does not know 9 names in Calls', page: 'train' },
    ],
    [
      'rows that the newest settings find',
      { joined: new Map([['calls', { rows: 400, found: 300, waiting: null, newest: { found: 400, waiting: null } }]]) },
      { title: '100 rows in Calls have no client', page: 'train', text: expect.stringContaining('find more of them') },
    ],
    [
      'rows of a table that the newest settings do without',
      { joined: new Map([['calls', { rows: 400, found: 300, waiting: 2, newest: { found: null, waiting: null } }]]) },
      { title: 'The live version does not know 2 names in Calls', page: 'train' },
    ],
    [
      'rows whose IDs only have to be tidied',
      { joined: new Map([['calls', { rows: 400, found: 300, waiting: null, untidy: 90 }]]) },
      { title: '100 rows in Calls have no client', page: 'recipe', text: expect.stringContaining('90 of them') },
    ],
    [
      'the same client twice, which only the newest recipe puts right',
      { dedupes: 'newest', seen: { active: 80, blank: new Map(), repeated: ['C-1'] } },
      { kind: 'repeated', weight: 1, page: 'train' },
    ],
    [
      'gaps',
      { seen: { active: 80, blank: new Map([['Seats', ['C-1', 'C-2']]]), repeated: [] } },
      {
        kind: 'blank',
        title: '“Seats” is blank for 2 clients',
        button: 'See which',
        list: { column: 'Seats', map: 2 },
      },
    ],
    [
      'gaps in a table that is too large to look at',
      { seen: null, tables: [{ ...firms, columns: [column('ID'), column('Seats', 1200)] }, calls] },
      { kind: 'blank', title: '“Seats” is blank on 1,200 rows', button: 'Open the source', list: null },
    ],
    [
      'rows without an ID',
      { tables: [{ ...firms, columns: [column('ID', 3)] }, calls] },
      { kind: 'blank', title: '“ID” is blank on 3 rows of Clients', button: 'Open the source' },
    ],
    [
      'values that cannot be read',
      {
        tables: [
          {
            ...firms,
            columns: [column('ID'), { ...column('Seats', 1), type: 'number' }],
            misfits: [{ column: 'Seats', count: 1 }],
          },
          calls,
        ],
        seen: { active: 80, blank: new Map([['Seats', ['C-1', 'C-2']]]), repeated: [] },
      },
      {
        ...{ kind: 'unread', title: '“Seats” cannot be read on 1 row of Clients', button: 'See which' },
        text: 'This column holds numbers, and anything else counts as blank. Correct it where the data is kept. With what was blank already, 2 clients have nothing there.',
      },
    ],
    [
      'the same client twice',
      { seen: { active: 80, blank: new Map(), repeated: ['C-1'] } },
      {
        kind: 'repeated',
        title: '1 client appears more than once',
        weight: 0,
        help: 'little',
        list: { column: null, map: 2 },
      },
    ],
  ])('says so about %s', (_, change, expected) => {
    const found = look(change);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject(expected);
  });

  it('puts first what the scores lean on, by how many it is about', () => {
    const blank = new Map([
      ['Sector', Array.from({ length: 80 }, (_, n) => `C-${n}`)],
      ['Seats', ['C-1', 'C-2', 'C-3', 'C-4']],
    ]);
    const o = { seen: { active: 80, blank, repeated: ['C-9'] }, sources: [crm, { ...desk, syncedAt: ago(5) }] };
    expect(look(o).map((p) => [p.title, p.help])).toEqual([
      ['Service desk was last copied 5 days ago', 'most'],
      ['“Seats” is blank for 4 clients', 'some'],
      ['“Sector” is blank for 80 clients', 'little'],
      ['1 client appears more than once', 'little'],
    ]);
    // Every fact counts the same before there is a version, so then the most gaps come first
    expect(look({ ...o, leans: evenly(map, recipe, firms.columns) }).map((p) => p.title)).toEqual([
      'Service desk was last copied 5 days ago',
      '“Sector” is blank for 80 clients',
      '“Seats” is blank for 4 clients',
      '1 client appears more than once',
    ]);
    // Without that step it can be any row of them that counts
    const kept = look({ ...o, dedupes: false }).find((p) => p.kind === 'repeated');
    expect(kept).toMatchObject({ help: 'some', weight: 1, page: 'recipe' });
  });
  it('says nothing of certain clients once the ID or the outcome has gone', () => {
    const seen = { active: 80, blank: new Map([['Seats', ['C-1']]]), repeated: ['C-2'] };
    expect(look({ guessed: true, seen })).toEqual([]);
  });
  it('says one thing once', () => {
    const old = { ...calls, columns: [column('Day', 0, '2026-04-30')] };
    const all = look({ tables: [firms, old], sources: [crm, { ...desk, status: 'failed' }] });
    expect(all.map((p) => p.title)).toEqual(['The last sync of Service desk failed']);
  });
  it('looks at a column that is only used outside, such as a company number', () => {
    const outside = [{ from: [{ table: 'firms', column: 'ID' }], weight: 1 }];
    expect(lookedAt(map, [])).toEqual(['Seats', 'Sector']);
    expect(lookedAt(map, outside)).toEqual(['Seats', 'Sector', 'ID']);
  });
  it('says once what two data maps have in common', () => {
    const gap = look({ seen: { active: 80, blank: new Map([['Seats', ['C-1']]]), repeated: [] } });
    expect(inOrder([...gap, ...gap])).toEqual(gap);
  });
  it('lets a source that is copied by hand be older', () => {
    const at = (days: number) => look({ sources: [{ ...crm, every: 'hand', syncedAt: ago(days) }, desk] });
    expect([at(44).length, at(45).length]).toEqual([0, 1]);
  });
});

describe('the rows of a joined table', () => {
  const used = (
    tidies: boolean | 'newest',
    count?: { found: number; tidied?: number; wait?: number },
    uses = true,
  ) => ({
    ...{ map, tidies, tables: (uses ? [firms, calls] : [firms]) as never },
    joined: new Map(
      count
        ? [
            [
              'calls',
              {
                ...{ rows: 400, found: count.found, tidied: count.tidied ?? 0 },
                names: count.wait === undefined ? null : ({ wait: count.wait } as never),
              },
            ],
          ]
        : [],
    ),
  });
  const newest = (now: ReturnType<typeof used>, next = now) => joinedOf(now, next).get('calls')?.newest;
  it('are matched as the recipe says', () => {
    const count = { found: 400, tidied: 30 };
    expect(joinedOf(used(true, count), used(true, count)).get('calls')).toMatchObject({ found: 400, untidy: 0 });
    const off = used(false, count);
    expect(joinedOf(off, off).get('calls')).toMatchObject({ found: 370, untidy: 30, newest: undefined });
  });
  it('are compared with the newest settings, where those are others', () => {
    const live = used(true, { found: 300, wait: 12 });
    expect(newest(live, used(true, { found: 380, wait: 3 }))).toEqual({ found: 380, waiting: 3 });
    expect(newest(live, used(true, undefined, false))).toEqual({ found: null, waiting: null });
    expect(newest(live, used(true))).toBeUndefined();
    expect(newest(used('newest', { found: 400, tidied: 30 }))).toEqual({ found: 400, waiting: null });
    expect(newest(used('newest', { found: 300, wait: 12 }))).toBeUndefined();
  });
});

it('names the kinds of data that nothing in use looks like', () => {
  expect(ideasFor([calls])).toEqual(['invoices', 'tickets', 'usage', 'satisfaction']);
  expect(ideasFor([{ label: 'Support cases', columns: [column('NPS')] }])).toEqual(['invoices', 'usage', 'contact']);
});
