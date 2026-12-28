import { expect, it } from 'vitest';
import { tally } from '../../src/erase.ts';

const first = {
  'table tickets': { rows: 4, copies: 2 },
  records: { scores: 3, single: 1 },
  runs: { files: 2 },
  batches: { together: 1 },
  reports: { changed: 1 },
  'dataset one': 3,
  'dataset two': 0,
  versions: { versions: [{ goal: 'a', number: 1 }] },
};

it('adds up what each part did', () => {
  expect(tally(null, { block: {}, links: {}, ...first, 'table clients': { rows: 0, copies: 0 } })).toEqual({
    ...{ rows: 4, tables: 1, copies: 2, scores: 4, runs: 2, datasets: 1, batches: 1, reports: 1 },
    versions: [{ goal: 'a', number: 1 }],
  });
});
it('counts what an earlier try did, and each version once', () => {
  const before = tally(null, first);
  const second = {
    'table clients': { rows: 1, copies: 3 },
    records: { scores: 0, single: 0 },
    'dataset one': 0,
    versions: { versions: [{ goal: 'a', number: 1 }] },
  };
  expect(tally(before, second)).toEqual({ ...before, rows: 5, tables: 2, copies: 3 });
  expect(tally(before, {})).toEqual(before);
});
