import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { inWords, kindOf, telling } from '../src/tell.ts';

const scratch = mkdtempSync(join(tmpdir(), 'churngrid-tell-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const health = join(scratch, 'last');
const LAST = '2026-12-31T11:59:00.000Z';
writeFileSync(health, LAST);
const base = (day: string) => ({ at: new Date(`2026-12-${day}T03:00:00Z`), segment: '', end: '' });
const folder = {
  path: scratch,
  bases: async () => [base('30'), base('02'), base('31')],
  lastDrill: async () => ({ at: new Date('2026-12-14T03:00:00Z'), ok: true, faults: [] }),
};
const given = { folder, scratch, health, problem: null };

describe('what the backups say about themselves', () => {
  it('is how far one can go back, how the last drill went and how much room is left', async () => {
    const told = await telling(given);
    expect(told).toMatchObject({
      last: LAST,
      from: '2026-12-02T03:00:00.000Z',
      drill: { ok: true, faults: [] },
      problem: null,
    });
    expect(told.free.backups).toBeGreaterThan(0);
  });
  it('is said also when the folder is gone, because that is when it matters', async () => {
    const gone = () => Promise.reject(new Error('EIO'));
    const told = await telling({
      ...given,
      folder: { path: join(scratch, 'gone'), bases: gone, lastDrill: gone },
      problem: 'away',
    });
    expect(told).toMatchObject({ last: LAST, from: null, drill: null, free: { backups: null }, problem: 'away' });
    // The other disk still matters
    expect(told.free.machine).toBeGreaterThan(0);
  });
  it('claims no backup before there is one', async () => {
    expect(await telling({ ...given, health: join(scratch, 'none') })).toMatchObject({ last: null, from: null });
  });
  it('always fits into its row, and ends no text of the query early', async () => {
    const faults = Array.from({ length: 9 }, () => `"it's"\n\u0000\u001b`.repeat(200));
    const told = await telling({
      ...given,
      folder: { ...folder, lastDrill: async () => ({ at: new Date(), ok: false, faults }) },
    });
    expect(JSON.stringify(told).length).toBeLessThan(4000);
    expect(told.drill?.faults.join('')).not.toMatch(/\p{Cc}/u);
    const query = inWords(told, "v1'; drop");
    expect(query).toMatch(/^select churngrid\.program_told\('v1''; drop', '\{.*\}'::jsonb\)$/);
    expect(query.replaceAll("''", '').split("'")).toHaveLength(5);
  });
  it('says what kind of fault it was, and never in the words of a program', () => {
    const fault = (code?: string) => Object.assign(new Error("open '/backup/files/kept/org/org_made_up'"), { code });
    expect(['ENOSPC', 'EACCES', 'EIO', undefined].map((code) => kindOf(fault(code)))).toEqual([
      'full',
      'refused',
      'away',
      'other',
    ]);
  });
});
