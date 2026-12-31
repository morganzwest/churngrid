import { MOST_WAYS, tidyId, tooManyWays } from '@churngrid/sources';
import { describe, expect, it } from 'vitest';
import {
  answered,
  chosen,
  type Like,
  Likes,
  MOST_ASKED,
  passing,
  type Said,
  saidOf,
  shownOf,
  undecided,
  type Where,
} from '../../src/said.ts';

const DAY = '2026-06-01';
const like = (id: string, where: Where = 'copies'): Like => ({
  id,
  name: null,
  places: [{ where, from: DAY, to: DAY }],
});
const said = (id: string, same: boolean | null, where?: Where): Said => ({ ...like(id, where), same });

describe('what is known about every ID that is like one', () => {
  it('is said once for each place, from the first day to the last', () => {
    const likes = new Likes('00123', tidyId);
    likes.add('runs', '123', '2026-03-01', '2026-04-01', 'Juniperfern Ltd');
    likes.add('runs', '123', '2026-02-01', '2026-02-01', 'Its old name');
    likes.add('copies', '00123', '2026-05-01', '2026-06-01');
    likes.add('sent', '123', DAY, DAY);
    expect(likes.all()).toEqual([
      {
        ...{ id: '123', name: 'Juniperfern Ltd' },
        places: [
          { where: 'runs', from: '2026-02-01', to: '2026-04-01' },
          { where: 'sent', from: DAY, to: DAY },
        ],
      },
      { id: '00123', name: null, places: [{ where: 'copies', from: '2026-05-01', to: '2026-06-01' }] },
    ]);
  });
  it('is nothing about an ID that a wider search found as well', () => {
    const likes = new Likes('C-109', tidyId);
    likes.add('runs', 'C-19', DAY, DAY);
    likes.add('runs', 'C-190', DAY, DAY);
    expect(likes.all()).toEqual([]);
  });
});

describe('which IDs a person still has to decide about', () => {
  it('are all but the one that they asked for', () => {
    const its = saidOf('C-07', [like('C-07'), like('C-7')], null);
    expect(undecided(its).map((s) => s.id)).toEqual(['C-7']);
    expect(undecided(saidOf('C-07', [like('C-07')], null))).toEqual([]);
  });
  it('are any that came after they had looked', () => {
    const before = [said('C-07', true), said('C-7', false)];
    const its = saidOf('C-07', [like('C-07'), like('C-7'), like('c 07', 'waiting')], before);
    expect(its.map((s) => [s.id, s.same])).toEqual([
      ['C-07', true],
      ['C-7', false],
      ['c 07', null],
    ]);
  });
  it('are only the new ones when they are asked again, and what they said before stays', () => {
    const before = [said('C-07', true), said('C-7', false), said('c 7', true), said('c 07', null)];
    const now = (same: string[], other: string[]) =>
      answered(before, 'C-07', { same, other }).said.map((s) => [s.id, s.same]);
    const rest = [
      ['C-07', true],
      ['C-7', false],
      ['c 7', true],
    ];
    expect(now([], ['c 07'])).toEqual([...rest, ['c 07', false]]);
    expect(now(['c 07'], [])).toEqual([...rest, ['c 07', true]]);
    // No answer, or two
    expect(now([], [])).toEqual([...rest, ['c 07', null]]);
    expect(now(['c 07'], ['c 07'])).toEqual([...rest, ['c 07', null]]);
    expect(answered(before, 'C-07', { same: [], other: [] }).missing.map((s) => s.id)).toEqual(['c 07']);
    // The one that they asked for is never somebody else
    expect(now([], ['c 07', 'C-07'])).toEqual([...rest, ['c 07', false]]);
  });
  it('are none that are gone already when an erasure begins again', () => {
    const before = [said('C-07', true), said('c 07', true, 'waiting'), said('C-7', false)];
    expect(chosen('C-07', saidOf('C-07', [like('C-7')], before))).toEqual({
      ...{ same: ['C-07', 'c 07'], others: ['C-7'], joined: true },
    });
  });
  it('are where they were as well, once an erasure has taken a part of them', () => {
    const before = [said('C07', true, 'runs'), said('C-07', false)];
    const again = saidOf('C07', [like('C07', 'batches'), like('C-07')], before);
    expect(again[0]?.places.map((p) => p.where)).toEqual(['batches', 'runs']);
    // So its rows in other tables still are its own
    expect(chosen('C07', again).joined).toBe(true);
  });
  it('are not left out because nobody has answered yet', () => {
    // Asked twice, and in between another one came
    expect(undecided(saidOf('C-07', [like('C-7')], [said('C-7', null)])).map((s) => s.id)).toEqual(['C-7']);
  });
});

describe('thousands of ways to write one ID', () => {
  const ways = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `C${'-'.repeat(from + i)}07`);
  const all = saidOf('C07', [like('C07'), ...ways(1, 2001).map((id) => like(id))], null);
  const open = (said: Said[]) => shownOf('C07', said).alike.flatMap((s) => (s.same === null ? s.id : []));
  it('are asked about so many at a time, until none is left', () => {
    let now = all;
    for (let turn = 0; turn < 2000 / MOST_ASKED; turn++) {
      const shown = open(now);
      expect(shown).toEqual(ways(1 + turn * MOST_ASKED, 1 + (turn + 1) * MOST_ASKED));
      const after = answered(now, 'C07', { same: shown.slice(0, 3), other: shown.slice(3) });
      expect(after.missing).toEqual([]);
      now = after.said;
    }
    expect(undecided(now)).toEqual([]);
    expect(shownOf('C07', now).ways).toEqual({ same: 121, other: 1880, open: 0 });
    // Nobody reads a page with all of them
    expect(shownOf('C07', now).alike.length).toBeLessThan(50);
  });
  it('can have one answer for all that were not shown, and for no other', () => {
    const shown = open(all);
    const { said, missing } = answered(all, 'C07', { same: shown.slice(1), other: [], rest: 'other' });
    // One that was shown is not among the rest
    expect(missing.map((s) => s.id)).toEqual(shown.slice(0, 1));
    expect(undecided(said).map((s) => s.id)).toEqual(shown.slice(0, 1));
    const done = answered(all, 'C07', { same: shown, other: [], rest: 'other' }).said;
    expect(chosen('C07', done)).toMatchObject({ same: ['C07', ...shown], others: ways(1 + MOST_ASKED, 2001) });
    // What they said before is not changed by it
    const last = answered(answered(all, 'C07', { same: shown, other: [] }).said, 'C07', {
      ...{ same: [], other: open(answered(all, 'C07', { same: shown, other: [] }).said), rest: 'other' },
    });
    expect(chosen('C07', last.said).same).toEqual(['C07', ...shown]);
  });
  it('do not hold up an erasure when only a file or a batch has one more', () => {
    const its = [
      said('C07', true),
      said('c07', null, 'batches'),
      said('C.07', null, 'hubspot'),
      said('C-07', null, 'single'),
    ];
    expect(passing(undecided(its)).map((s) => s.id)).toEqual(['c07', 'C.07']);
    // Since then a copy has brought it, which counts and not where it was before
    const now = saidOf('C07', [like('C07'), like('c07', 'copies')], its);
    expect(undecided(now).map((s) => s.id)).toEqual(['c07']);
    expect(passing(undecided(now))).toEqual([]);
  });
  it('are taken from another system up to a number, and the ones that were taken stay good', () => {
    const isTooMany = tooManyWays();
    const some = ways(1, MOST_WAYS + 3);
    expect(some.filter(isTooMany)).toEqual(some.slice(MOST_WAYS));
    expect(some.filter(isTooMany)).toEqual(some.slice(MOST_WAYS));
    // Somebody else
    expect(isTooMany('C-08')).toBe(false);
  });
});

describe('whose the rows of other tables are', () => {
  const joined = (record: string, ...its: Said[]) => chosen(record, its).joined;
  it('is the one who is a record, and not an ID that somebody only typed once', () => {
    expect(joined('00123', said('00123', true, 'single'), said('123', false))).toBe(false);
    expect(joined('00123', said('00123', true, 'batches'), said('123', false, 'reports'))).toBe(false);
    // Together they are one
    expect(joined('00123', said('00123', true, 'single'), said('123', true))).toBe(true);
  });
  it('is the one that was asked for when nobody else is a record', () => {
    expect(joined('00123', said('00123', true, 'single'), said('123', false, 'actions'))).toBe(true);
    expect(joined('00123', said('00123', true, 'waiting'), said('123', false))).toBe(true);
    expect(joined('00123')).toBe(true);
  });
});
