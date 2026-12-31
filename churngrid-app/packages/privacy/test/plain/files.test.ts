import { expect, it } from 'vitest';
import type { Manifest } from '../../../sources/src/index.ts';
import { type Copy, partsOf, partsWithDays, withParts } from '../../src/files.ts';

const part = (snapshot: string, rows: number) => ({ snapshot, fingerprint: 'f'.repeat(64), rows });
const manifest = {
  ...{ table: 't', key: 'ID', rows: 10, blocked: 2, no_key: 9 },
  parts: [part('one', 4), part('two', 6)],
  columns: [{ name: 'ID', blank: 9, distinct: 10 }],
} as unknown as Manifest;

it('lists a part that several copies share once', () => {
  // A try that stopped had written the second list, but not the first
  const second = { ...manifest, parts: [part('one', 3), part('three', 5)] };
  const parts = partsOf([
    { at: 'two', manifest },
    { at: 'three', manifest: second },
  ]);
  const its = [
    { item: { snapshot: 'one', part: 0 }, rows: 4 },
    { item: { snapshot: 'two', part: 1 }, rows: 6 },
    { item: { snapshot: 'three', part: 1 }, rows: 5 },
  ];
  expect(parts).toMatchObject(its);
});
it('says from when to when copies had a part', () => {
  const second = { ...manifest, parts: [part('one', 3), part('three', 5)] };
  const copy = (day: string, at: string) =>
    ({ takenAt: new Date(`${day}T09:00:00Z`), tables: { t: { at } } }) as unknown as Copy;
  const copies = [copy('2026-03-01', 'two'), copy('2026-04-01', 'three'), copy('2026-05-01', 'three')];
  const parts = partsWithDays(copies, 't', [
    { at: 'three', manifest: second },
    { at: 'two', manifest },
  ]);
  expect(parts).toMatchObject([
    { item: { snapshot: 'one', table: 't', part: 0 }, from: '2026-03-01', to: '2026-05-01' },
    { item: { snapshot: 'two', part: 1 }, from: '2026-03-01', to: '2026-03-01' },
    { item: { snapshot: 'three', part: 1 }, from: '2026-04-01', to: '2026-05-01' },
  ]);
});
it('never says more about a table than it has rows, and how many were left out', () => {
  expect(withParts(manifest, [part('one', 3), part('two', 5)])).toMatchObject({
    ...{ rows: 8, blocked: 4, no_key: 8 },
    columns: [{ blank: 8, distinct: 8 }],
  });
});
