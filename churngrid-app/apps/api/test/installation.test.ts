import { type BackupsTold, PARTS } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { type Found, judge } from '../src/installation.ts';

const NOW = Date.parse('2026-12-31T12:00:00Z');
const before = (minutes: number) => new Date(NOW - minutes * 60_000);
const TOLD: BackupsTold = {
  last: before(1).toISOString(),
  from: '2026-11-26T03:00:00.000Z',
  drill: { at: '2026-12-14T03:00:00.000Z', ok: true, faults: [] },
  free: { backups: 412e9, machine: 96e9 },
  problem: null,
};
const row = (name: string, more: object = {}) => ({
  name,
  release: 'v1.4.0',
  since: before(90),
  at: before(0),
  told: name === 'backup' ? TOLD : {},
  ...more,
});
const found = (more: Partial<Found> = {}): Found => ({
  release: 'v1.4.0',
  mail: true,
  programs: [row('worker'), row('backup')],
  answers: { storage: true, engine: true, reader: true, guard: true },
  ...more,
});
const say = (given: Partial<Found>, name: string) => judge(found(given), NOW).parts.find((p) => p.name === name);
const backups = (told: Partial<BackupsTold>, more: object = {}) =>
  say({ programs: [row('worker'), row('backup', { told: { ...TOLD, ...told }, ...more })] }, 'backup');

describe('how an installation is doing', () => {
  it('names every part, and finds nothing wrong where all is well', () => {
    const page = judge(found(), NOW);
    expect(page.parts.map((p) => p.name)).toEqual(Object.keys(PARTS));
    expect(page.parts.filter((p) => p.state !== 'works')).toEqual([]);
    expect(page).toMatchObject({ release: 'v1.4.0', since: before(90).toISOString(), mail: true, backups: TOLD });
  });

  it('says which part does not answer', () => {
    const { parts } = judge(found({ answers: { storage: true, engine: false, reader: true, guard: true } }), NOW);
    expect(parts.filter((p) => p.state !== 'works')).toEqual([
      { name: 'engine', state: 'fails', problem: 'It does not answer.' },
    ]);
  });

  it('claims nothing about what it cannot know while the database is away', () => {
    const page = judge(found({ programs: undefined }), NOW);
    expect(page.parts.filter((p) => p.state === 'fails').map((p) => p.name)).toEqual(['postgres', 'worker', 'backup']);
    expect(page).toMatchObject({ backups: null, since: null });
  });

  it.each([
    ['has never started', [], 'It has not started yet.'],
    ['has gone quiet', [row('worker', { at: before(14) })], 'It has not said anything for 14 minutes.'],
    ['is of another release', [row('worker', { release: 'v1.3.0' })], 'It still runs v1.3.0. Start it again.'],
  ])('says that the worker %s', (_, programs, problem) => {
    expect(say({ programs }, 'worker')).toMatchObject({ state: 'fails', problem });
  });
  it('gives the worker two minutes, because it is heard from four times in one', () => {
    expect(say({ programs: [row('worker', { at: before(1.9) })] }, 'worker')?.state).toBe('works');
  });
  it('says nothing of a release that nobody wrote down', () => {
    const page = judge(found({ release: '', programs: [row('worker', { release: '' })] }), NOW);
    expect(page.release).toBeNull();
    expect(page.parts.find((p) => p.name === 'worker')?.state).toBe('works');
  });
  it('does not say since when another release has run', () => {
    expect(judge(found({ release: 'v1.5.0' }), NOW).since).toBeNull();
  });
});

describe('what is said of the backups', () => {
  it.each<[string, Partial<BackupsTold>, string, string]>([
    ['is late', { last: before(190).toISOString() }, 'fails', 'The last one is from 3 hours ago. The folder of'],
    ['is late and why', { last: before(10).toISOString(), problem: 'ENOSPC' }, 'fails', '10 minutes ago. ENOSPC'],
    ['failed a test', { drill: { at: TOLD.last ?? '', ok: false, faults: ['No room.'] } }, 'fails', 'No room.'],
    ['has little room', { free: { backups: 4e9, machine: 96e9 } }, 'look', 'little room'],
    ['has never worked', { last: null, problem: 'EACCES' }, 'fails', 'There is no backup yet. EACCES'],
  ])('%s', (_, told, state, words) => {
    const it = backups(told);
    expect(it?.state).toBe(state);
    expect(it?.problem).toContain(words);
  });
  it('leaves the first one its time, and no more', () => {
    expect(backups({ last: null }, { since: before(5) })?.state).toBe('look');
    expect(backups({ last: null }, { since: before(61) })?.state).toBe('fails');
    expect(say({ programs: [row('worker')] }, 'backup')).toMatchObject({ state: 'look' });
  });
  it('does not mind one round that failed while the last backup is new', () => {
    expect(backups({ problem: 'The connection was lost' })?.state).toBe('works');
  });
  it('believes nothing in another shape', () => {
    const programs = [row('worker'), row('backup', { told: { last: 'yesterday' } })];
    expect(judge(found({ programs }), NOW).backups).toBeNull();
  });
});
