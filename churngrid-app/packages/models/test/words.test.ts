import { FIRST } from '@churngrid/settings';
import { expect, it } from 'vitest';
import { inWords } from '../src/words.ts';

it('says why something gives the answer away, whichever group has it', () => {
  const found = { level: 'stop', label: 'Tickets', leave_out: { kind: 'table', id: 'tbl_1' } } as const;
  const text = (code: 'leak_covers' | 'leak_filled', yes: number, rest: number) =>
    inWords({ ...found, code, yes, rest }, FIRST.question).text;
  expect(text('leak_filled', 1, 0.001)).toBe(
    'It is filled in for 100% of clients that left and under 1% of the others. It was probably written down because they left. Nobody can allow it.',
  );
  // A table of today's clients only
  expect(text('leak_covers', 0.03, 0.95)).toBe(
    'It has rows for 3% of clients that left and 95% of the others. It was probably emptied or removed because they left. Nobody can allow it.',
  );
});
