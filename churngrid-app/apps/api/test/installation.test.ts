import { type BackupsTold, PARTS } from '@churngrid/contract';
import type { Db } from '@churngrid/db';
import { describe, expect, it } from 'vitest';
import { type Found, Installation, judge } from '../src/installation.ts';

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
    [
      'is of another release',
      [row('worker', { release: 'v1.3.0' })],
      'It still runs v1.3.0. ./churngrid install starts the right one.',
    ],
  ])('says that the worker %s', (_, programs, problem) => {
    expect(say({ programs }, 'worker')).toMatchObject({ state: 'fails', problem });
  });
  it.each([
    ['comparing', 'starts', 'compares the database'],
    ['missing', 'fails', 'not all of it. Nothing runs until somebody has read “After a restore”'],
    ['unreadable', 'fails', 'cannot be opened. Nothing runs until somebody has read “After a restore”'],
    ['away', 'fails', 'tries again every half minute'],
  ])('says that the worker holds everything after a restore (%s)', (held, state, problem) => {
    expect(say({ programs: [row('worker', { told: { held } })] }, 'worker')).toMatchObject({
      state,
      problem: expect.stringContaining(problem),
    });
    expect(say({ programs: [row('worker', { told: { held: null } })] }, 'worker')?.state).toBe('works');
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
    ['are late', { last: before(190).toISOString() }, 'fails', '3 hours ago. The folder of the backups may be'],
    [
      'are late, and why',
      { last: before(10).toISOString(), problem: 'full' },
      'fails',
      '10 minutes ago. The folder of the backups is full',
    ],
    ['failed a test', { drill: { at: TOLD.last ?? '', ok: false, faults: ['No room.'] } }, 'fails', 'No room.'],
    ['are from tomorrow', { last: before(-1440).toISOString() }, 'fails', 'The clock of the machine is wrong'],
    ['have little room', { free: { backups: 4e9, machine: 96e9 } }, 'look', '4 GB are free in the folder'],
    ['leave little room', { free: { backups: null, machine: 3e9 } }, 'look', '3 GB are free on the machine'],
    [
      'have never worked',
      { last: null, problem: 'refused' },
      'fails',
      'There is no backup yet. The backups may not write',
    ],
  ])('%s', (_, told, state, words) => {
    const it = backups(told);
    expect(it?.state).toBe(state);
    expect(it?.problem).toContain(words);
  });
  it('leaves the first one its time, and no more', () => {
    expect(backups({ last: null }, { since: before(5) })?.state).toBe('starts');
    expect(backups({ last: null }, { since: before(61) })?.state).toBe('fails');
    expect(say({ programs: [row('worker', { since: before(5) })] }, 'backup')?.state).toBe('starts');
    expect(say({ programs: [row('worker', { since: before(61) })] }, 'backup')?.state).toBe('fails');
  });
  it('says so when the program that makes them has stopped', () => {
    expect(backups({ last: before(190).toISOString() }, { at: before(190) })?.problem).toContain(
      'The program that makes them has not said anything for 3 hours.',
    );
  });
  it('does not mind one round that failed while the last backup is new', () => {
    expect(backups({ problem: 'other' })?.state).toBe('works');
  });
  it('believes nothing in another shape', () => {
    const programs = [row('worker'), row('backup', { told: { last: 'yesterday' } })];
    expect(judge(found({ programs }), NOW).backups).toBeNull();
  });
});

it('says each part in a line, and sends nothing to a terminal that a program made up', async () => {
  const programs = [row('worker', { release: 'v1\u001b[2J' }), row('backup')];
  const yes = async () => true;
  const { lines, well } = await new Installation({
    db: { withoutTenant: async () => programs } as unknown as Db,
    release: 'v1.4.0',
    mail: true,
    ask: { storage: yes, engine: yes, reader: yes, guard: async () => false },
  }).check();
  expect(well).toBe(false);
  expect(lines).toHaveLength(7);
  expect(lines.join('')).not.toMatch(/\p{Cc}/u);
  expect(lines).toContain('  FAILED   Outbound guard: It does not answer. ./churngrid logs guard says more.');
});
