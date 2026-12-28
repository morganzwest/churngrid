import { expect, it } from 'vitest';
import tidy from '../../contract/src/tidy.json' with { type: 'json' };
import { tidyId } from '../../sources/src/tidied.ts';
import { valuesOf } from '../src/records.ts';

const columns = [
  { name: 'Client ID', type: 'id' },
  { name: 'Fee', type: 'number' },
  { name: 'Since', type: 'date' },
  { name: 'VIP', type: 'yes_no' },
  { name: 'Plan', type: 'category' },
  { name: 'Old', type: 'empty' },
] as const;
const read = (record: Parameters<typeof valuesOf>[3]) => valuesOf([...columns], 'Client ID', 'C-1', record);
const wrong = (record: Parameters<typeof read>[0]) => read(record).errors.map(({ field, message }) => [field, message]);

it('keeps values as a copy would', () => {
  expect(read({ Fee: 12.5, Since: ' 2026-02-28T10:00:00Z', VIP: false, Plan: ' Gold ', Old: 7 }).given).toEqual({
    ...{ 'Client ID': 'C-1', Fee: 12.5, Since: '2026-02-28', VIP: false, Plan: 'Gold', Old: '7' },
  });
  // Unknown, and not the same as left out
  expect(read({ 'Client ID': 'C-1', Fee: null, Since: '  ' })).toEqual({
    given: { 'Client ID': 'C-1', Fee: null, Since: null },
    errors: [],
  });
});
it('says what is wrong with each value', () => {
  expect(wrong({ Fee: '12', Since: '2026-02-30', VIP: 'yes', Plan: true, Colour: 'red', 'Client ID': 'C-2' })).toEqual([
    ['Fee', 'Enter a number.'],
    ['Since', 'Enter a day, such as 2026-12-28.'],
    ['VIP', 'Send true or false.'],
    ['Plan', 'Enter text.'],
    ['Colour', 'No column of this name is copied. Write it as it is under Data map, with the same capitals.'],
    ['Client ID', 'This is another ID than the one in the address.'],
  ]);
  for (const day of ['0026-01-01', '2026-1-1', '28/12/2026', '2026-13-01', 20261228])
    expect(wrong({ Since: day }), String(day)).toHaveLength(1);
  expect(wrong({ Plan: 2 ** 60 })[0]?.[1]).toContain('Send this as text.');
  const numbered = [{ name: 'No', type: 'number' as const }];
  expect(['7', '007', 'ABC', 'NaN'].map((id) => valuesOf(numbered, 'No', id, {}).errors.length)).toEqual([0, 1, 1, 1]);
});
it('tidies an ID as the reader and the engine do', () => {
  for (const [id = '', tidied] of tidy.ids) expect(tidyId(id), id).toBe(tidied);
});
