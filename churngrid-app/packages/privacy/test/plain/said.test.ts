import { tidyId } from '@churngrid/sources';
import { describe, expect, it } from 'vitest';
import { answered, chosen, type Like, Likes, type Said, saidOf, undecided, type Where } from '../../src/said.ts';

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
      answered(before, 'C-07', { same, other }).map((s) => [s.id, s.same]);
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
    // The one that they asked for is never somebody else
    expect(now([], ['c 07', 'C-07'])).toEqual([...rest, ['c 07', false]]);
  });
  it('are none that are gone already when an erasure begins again', () => {
    const before = [said('C-07', true), said('c 07', true, 'waiting'), said('C-7', false)];
    expect(chosen('C-07', saidOf('C-07', [like('C-7')], before))).toEqual({
      ...{ same: ['C-07', 'c 07'], others: ['C-7'], joined: true },
    });
  });
  it('are not left out because nobody has answered yet', () => {
    // Asked twice, and in between another one came
    expect(undecided(saidOf('C-07', [like('C-7')], [said('C-7', null)])).map((s) => s.id)).toEqual(['C-7']);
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
