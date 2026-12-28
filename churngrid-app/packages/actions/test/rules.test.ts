import { expect, it } from 'vitest';
import { ownerFor } from '../src/index.ts';

const people = [
  { id: 'usr_1', name: 'Priya Nand' },
  { id: 'usr_2', name: 'Tom Ashdown' },
  { id: 'usr_3', name: 'Tom Ashdown' },
  { id: 'usr_4', name: '' },
];
it('finds the account manager that the data names, however it is written', () => {
  expect(ownerFor('Priya Nand', people)).toBe('usr_1');
  expect(ownerFor('  PRIYA   nand ', people)).toBe('usr_1');
});
it('guesses nobody', () => {
  for (const manager of [null, '', ' ', 'P. Nand', 'Priya', 'Tom Ashdown'])
    expect(ownerFor(manager, people)).toBeNull();
});
