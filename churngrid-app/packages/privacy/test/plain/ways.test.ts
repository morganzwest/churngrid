import { describe, expect, it } from 'vitest';
import { type Seen, waysOf } from '../../src/ways.ts';

const seen = (some: Partial<Seen>): Seen => ({ copies: [], runs: [], sent: [], kept: [], ...some });
const only = (id: string) => ({ ids: [id], every: false });
const blocked = (every: boolean, ...ids: string[]) => ({ blocked: { has: (id: string) => ids.includes(id), every } });

describe('which ways to write an ID mean one record', () => {
  it('is the one that the source has, with those that were sent', () => {
    for (const id of ['123', '00123'])
      expect(waysOf(id, seen({ copies: ['123'], runs: ['123'], sent: ['00123'] }))).toEqual({
        ids: id === '123' ? ['123', '00123'] : ['00123', '123'],
        every: false,
      });
  });
  it('is never somebody else for an ID that nobody uses', () => {
    expect(waysOf('00123', seen({ copies: ['123'], runs: ['123'], sent: ['123'] }))).toEqual(only('00123'));
    expect(waysOf('00123', seen({ sent: ['123'] }))).toEqual(only('00123'));
    // Whoever scored it once does not make it one of the records
    expect(waysOf('00123', seen({ copies: ['123'], sent: ['123'], kept: ['00123'] }))).toEqual(only('00123'));
  });
  it('is only the one that was asked for when the source has two', () => {
    expect(waysOf('C-07', seen({ copies: ['C-07', 'C-7'], sent: ['c07'] }))).toEqual(only('C-07'));
    // One of them has left, and is only in an old run
    expect(waysOf('C-07', seen({ copies: ['C-07'], runs: ['C-07', 'C-7'], sent: ['c07'] }))).toEqual(only('C-07'));
  });
  it('is every way for one that no source has had', () => {
    const its = seen({ sent: ['new 77'], runs: ['new 77'], kept: ['NEW-77', 'new 77'] });
    expect(waysOf('new 77', its)).toEqual({ ids: ['new 77', 'NEW-77'], every: true });
  });
  it('leaves what was only scored alone when the source has the record', () => {
    const its = seen({ copies: ['C-07'], sent: ['c07'], kept: ['C-7'] });
    expect(waysOf('C-07', its)).toEqual({ ids: ['C-07', 'c07'], every: false });
  });
});

describe('an erasure', () => {
  const both = { ids: ['123', '00123'], every: false };
  it('takes no ID that was not on the page', () => {
    const its = seen({ copies: ['123'], sent: ['00123', '0123'] });
    expect(waysOf('123', its, { confirmed: only('123') })).toEqual(only('123'));
    expect(waysOf('123', its, { confirmed: both })).toEqual(both);
    // The copies that had it have ended since
    expect(waysOf('123', seen({ sent: ['123', '0123'] }), { confirmed: both })).toEqual(only('123'));
  });
  it('leaves an ID that has become somebody else since', () => {
    expect(waysOf('123', seen({ copies: ['123', '00123'], sent: ['00123'] }), { confirmed: both })).toEqual(
      only('123'),
    );
  });
  it('takes the one that a copy has brought since every way was confirmed, but not two', () => {
    const confirmed = { ids: ['new 88'], every: true };
    const its = { sent: ['new 88'], kept: ['New.88'] };
    expect(waysOf('new 88', seen({ ...its, copies: ['NEW-88'] }), { confirmed })).toEqual({
      ids: ['new 88', 'NEW-88', 'New.88'],
      every: true,
    });
    expect(waysOf('new 88', seen({ ...its, copies: ['NEW-88', 'NEW-088'] }), { confirmed })).toEqual(only('new 88'));
  });
  it('that begins again takes what was blocked, whatever is left of it', () => {
    // The other one of two is alone in the copies by now
    const two = seen({ copies: ['C-7'], sent: ['C-07'] });
    expect(waysOf('C-07', two, { ...blocked(false, 'C-07'), confirmed: only('C-07') })).toEqual(only('C-07'));
    const its = seen({ copies: ['123'], sent: ['00123'] });
    expect(waysOf('00123', its, { ...blocked(false, '123', '00123'), confirmed: both })).toEqual({
      ids: ['00123', '123'],
      every: false,
    });
    // Its scores are gone, but not yet the files of the runs that they came from
    expect(waysOf('00123', seen({ sent: ['00123'] }), { ...blocked(false, '123', '00123'), confirmed: both })).toEqual({
      ids: ['00123', '123'],
      every: false,
    });
    const confirmed = { ids: ['new 77'], every: true };
    expect(waysOf('new 77', seen({ kept: ['NEW-77'] }), { ...blocked(true, 'new 77'), confirmed })).toEqual({
      ids: ['new 77', 'NEW-77'],
      every: true,
    });
  });
});
