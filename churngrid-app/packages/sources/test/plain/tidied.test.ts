import { expect, it } from 'vitest';
import { meansOne } from '../../src/tidied.ts';

const meant = [{ column: 'Client ID', exact: ['C-0012'], tidy: ['c12'] }];
it.each([
  ['the same', 'C-0012', true],
  ['with spaces around it', ' C-0012 ', true],
  ['written another way', 'c 12', true],
  ['another one', 'C-120', false],
  ['blank', null, false],
])('knows whose row it is by a value that is %s', (_, value, is) => {
  expect(meansOne({ 'Client ID': value, Other: 'C-0012' }, meant)).toBe(is);
});
it('can compare values that are only known by a hash', () => {
  const hash = (value: string) => `#${value}`;
  expect(meansOne({ 'Client ID': 'C-0012' }, [{ column: 'Client ID', exact: ['#C-0012'], tidy: [] }], hash)).toBe(true);
  expect(meansOne({ 'Client ID': 'C 12' }, [{ column: 'Client ID', exact: [], tidy: ['#c12'] }], hash)).toBe(true);
});
