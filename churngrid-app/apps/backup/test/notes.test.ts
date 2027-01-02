import type { NoteKind, NoteName } from '@churngrid/storage';
import { expect, it } from 'vitest';
import { since } from '../src/notes.ts';

const note = (number: number, kind: NoteKind): NoteName => ({
  number,
  kind,
  at: new Date(),
  org: 'org',
  request: null,
});

it('a restore says how many of each were written down after the moment it went back to', () => {
  const all = [
    note(1, 'erasure'),
    note(2, 'key-closed'),
    note(3, 'erasure'),
    note(4, 'member-removed'),
    note(5, 'member-in'),
    note(6, 'member-suspended'),
    note(7, 'key-closed'),
    note(8, 'token-closed'),
    note(9, 'deletion-asked'),
    note(10, 'deletion-cancelled'),
  ];
  expect(since(all, 2).slice(1, 6)).toEqual([
    '  1 erasure. ChurnGrid does them again when it starts',
    '  2 times that somebody was removed or suspended',
    '  1 API key revoked or replaced',
    '  1 directory token removed',
    '  2 steps in deleting a workspace or an organisation',
  ]);
  expect(since(all, 10)[1]).toContain('0 erasures');
});
it('a restore that finds no list says that ChurnGrid will wait, and where to read on', () => {
  const said = since(undefined, 0).join('\n');
  expect(said).toContain('There is no list');
  expect(said).toContain('sends nothing until you say so');
  expect(said).toContain('docs/RUNNING.md');
});
