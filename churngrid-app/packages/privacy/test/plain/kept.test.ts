import { describe, expect, it } from 'vitest';
import { copiesToEnd, monthsAgo, runsToEnd, trailBefore } from '../../src/kept.ts';

const now = new Date('2027-03-31T02:00:00Z');
const day = (text: string, hour = 6) => new Date(`${text}T${String(hour).padStart(2, '0')}:00:00Z`);

describe('how long things are kept', () => {
  it.each([
    [1, '2027-02-28'],
    [3, '2026-12-31'],
    [13, '2026-02-28'],
    [37, '2024-02-29'],
  ])('%i months ago', (months, then) => expect(monthsAgo(now, months).toISOString().slice(0, 10)).toBe(then));

  it('keeps the last run of each day after a month, and nothing older than the time that was set', () => {
    const run = (id: string, day_: string, hour: number, goalId = 'a') => ({
      ...{ id, goalId, day: day_, at: day(day_, hour) },
    });
    const all = [
      run('years ago', '2024-01-01', 6),
      run('the only one of another question', '2024-01-01', 6, 'b'),
      run('morning', '2027-02-01', 6),
      run('evening', '2027-02-01', 18),
      run('evening elsewhere', '2027-02-01', 17, 'c'),
      run('this month, morning', '2027-03-20', 6),
      run('this month, evening', '2027-03-20', 18),
    ];
    expect(runsToEnd(all, now, { runMonths: 24 }).map((r) => r.id)).toEqual(['morning', 'years ago']);
    expect(runsToEnd(all, now, { runMonths: 84 }).map((r) => r.id)).toEqual(['morning']);
  });

  it('keeps a copy behind a live version, and the newest of each source', () => {
    const copy = (id: string, sourceId: string, taken: string, at = id) => ({
      ...{ id, sourceId, takenAt: day(taken), tables: { clients: { at } } },
    });
    const all = [
      copy('first', 's', '2024-01-01'),
      copy('second', 's', '2024-02-01'),
      // Nothing had changed, so its list of parts is with the one before
      copy('third', 's', '2024-03-01', 'second'),
      copy('fourth', 's', '2024-04-01'),
      copy('new', 's', '2027-03-01'),
      copy('never again', 'gone quiet', '2023-01-01'),
    ];
    const over = (at: string[]) =>
      copiesToEnd(all, [{ table: 'clients', copies: at.map((a) => ({ at: a })) }], now, { copyMonths: 24 });
    expect(over([]).map((c) => c.id)).toEqual(['first', 'second', 'third', 'fourth']);
    expect(over(['second']).map((c) => c.id)).toEqual(['first', 'fourth']);
  });

  it('clears an audit trail by whole months', () => {
    expect(trailBefore(now, { trailMonths: 12 }).toISOString()).toBe('2026-03-01T00:00:00.000Z');
  });
});
