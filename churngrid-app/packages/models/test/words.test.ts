import { PURPOSES } from '@churngrid/contract';
import { FIRST } from '@churngrid/settings';
import { expect, it } from 'vitest';
import { inWords } from '../src/words.ts';

it('says why something gives the answer away, whichever group has it', () => {
  const found = { level: 'stop', label: 'Tickets', leave_out: { kind: 'table', id: 'tbl_1' } } as const;
  const text = (code: 'leak_covers' | 'leak_filled', yes: number, rest: number) =>
    inWords({ ...found, code, yes, rest }, FIRST.question).text;
  expect(text('leak_filled', 1, 0.001)).toBe(
    'It is filled in for 100% of clients that left and under 1% of the others. It was probably written down because they left. Training cannot start until it is left out.',
  );
  // A table of today's clients only
  expect(text('leak_covers', 0.03, 0.95)).toBe(
    'It has rows for 3% of clients that left and 95% of the others. It was probably emptied or removed because they left. Training cannot start until it is left out.',
  );
});

it('reads well for another question, and for one record', () => {
  const title = (check: Parameters<typeof inWords>[0]) => inWords(check, PURPOSES.lost.question).title;
  expect(title({ level: 'stop', code: 'outcomes', found: 1, needed: 30 })).toBe('1 deal that was lost');
  expect(title({ level: 'stop', code: 'others', found: 2, needed: 30 })).toBe('2 deals that were won');
  expect(title({ level: 'ok', code: 'balance', share: 0.03 })).toBe('3% of the rows are deals that were lost');
});
