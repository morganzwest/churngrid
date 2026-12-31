import { tidyId } from '@churngrid/sources';
import { describe, expect, it } from 'vitest';
import { type Seen, type Ways, waysOf } from '../../src/ways.ts';

const seen = (some: Partial<Seen>): Seen => ({ copies: [], runs: [], sent: [], kept: [], ...some });
const fresh = (...ids: string[]) => ids.map((id) => ({ id, fresh: true }));
/** Sent while a source had it, which is how most changes come. */
const known = (...ids: string[]) => ids.map((id) => ({ id, fresh: false }));
const ways = (ids: string[], more: Partial<Ways> = {}): Ways => ({ ids, every: false, stray: false, ...more });
const erased = (exact: string[], tidy: string[] = []) => ({
  erased: (id: string, how?: 'exact' | 'tidy') =>
    (how !== 'tidy' && exact.includes(id)) || (how !== 'exact' && tidy.includes(tidyId(id))),
});

describe('which ways to write an ID mean one record', () => {
  it('is the one that the source has, with a new one that was sent', () => {
    const its = seen({ copies: ['123'], runs: ['00123', '123'], sent: fresh('00123') });
    expect(waysOf('123', its)).toEqual(ways(['123', '00123']));
    expect(waysOf('00123', its)).toEqual(ways(['00123', '123']));
  });
  it('is never somebody else for an ID that nobody uses, and says so', () => {
    const stray = ways(['00123'], { stray: true });
    expect(waysOf('00123', seen({ copies: ['123'], runs: ['123'], sent: known('123') }))).toEqual(stray);
    expect(waysOf('00123', seen({ copies: ['123'] }))).toEqual(stray);
    expect(waysOf('00123', seen({ sent: fresh('123') }))).toEqual(stray);
    // Whoever scored it once does not make it one of the records
    expect(waysOf('00123', seen({ copies: ['123'], sent: fresh('123'), kept: ['00123'] }))).toEqual(stray);
    // When nobody has it in any way, rows of other tables under it are all that there is
    expect(waysOf('00123', seen({}))).toEqual(ways(['00123']));
  });
  it('is only the one that was asked for when the source has two', () => {
    expect(waysOf('C-07', seen({ copies: ['C-07', 'C-7'], sent: fresh('c07') }))).toEqual(ways(['C-07']));
  });
  it('is only that one also when the other has left, whatever was sent about either', () => {
    for (const [id, other] of [
      ['C-07', 'C-7'],
      ['C-7', 'C-07'],
    ] as const) {
      const two = ['C-07', 'C-7'];
      for (const sent of [[], known('C-07'), known('C-7')])
        expect(waysOf(id, seen({ copies: ['C-7'], runs: two, sent }))).toEqual(ways([id]));
      // The runs have ended too, and the audit trail still knows that the source had it
      expect(waysOf(id, seen({ copies: [other], sent: known(id) }))).toEqual(ways([id]));
      // No copy has either, and one can come back
      expect(waysOf(id, seen({ runs: two, sent: known('C-07') }))).toEqual(ways([id]));
    }
  });
  it('is one record that was scored under both, when no copy since has had the one that was sent', () => {
    // Somebody sent it before the first run, which then scored both
    expect(waysOf('C-12', seen({ copies: ['C-12'], runs: ['C-12', 'c 12'], sent: fresh('c 12') }))).toEqual(
      ways(['C-12', 'c 12']),
    );
  });
  it('does not count one that was erased before, unless it is the same', () => {
    expect(waysOf('C-7', seen({ copies: ['C-7'], sent: fresh('C-07') }), erased(['C-07']))).toEqual(ways(['C-7']));
  });
  it('is every way for one that no source has had', () => {
    const its = seen({ sent: fresh('new 77'), runs: ['new 77'], kept: ['NEW-77', 'new 77'] });
    expect(waysOf('new 77', its)).toEqual(ways(['new 77', 'NEW-77'], { every: true }));
    // One that has left can come back, and then by its own ID
    expect(waysOf('C-07', seen({ sent: known('C-07'), runs: ['C-07'], kept: ['C-7'] }))).toEqual(ways(['C-07']));
  });
  it('leaves what was only scored alone when the source has the record', () => {
    const its = seen({ copies: ['C-07'], sent: fresh('c07'), kept: ['C-7'] });
    expect(waysOf('C-07', its)).toEqual(ways(['C-07', 'c07']));
  });
});

describe('an erasure', () => {
  const both = ways(['123', '00123']);
  it('takes no ID that was not on the page', () => {
    const its = seen({ copies: ['123'], sent: fresh('00123', '0123') });
    expect(waysOf('123', its, { confirmed: ways(['123']) })).toEqual(ways(['123']));
    expect(waysOf('123', its, { confirmed: both })).toEqual(both);
    // The copies that had it have ended since
    expect(waysOf('123', seen({ sent: fresh('123', '0123') }), { confirmed: both })).toEqual(ways(['123']));
  });
  it('leaves an ID that has become somebody else since', () => {
    const its = seen({ copies: ['123', '00123'], sent: fresh('00123') });
    expect(waysOf('123', its, { confirmed: both })).toEqual(ways(['123']));
  });
  it('takes the one that a copy has brought since every way was confirmed, but not two', () => {
    const confirmed = ways(['new 88'], { every: true });
    const its = { sent: fresh('new 88'), runs: ['new 88'], kept: ['New.88'] };
    expect(waysOf('new 88', seen({ ...its, copies: ['NEW-88'] }), { confirmed })).toEqual(
      ways(['new 88', 'NEW-88', 'New.88'], { every: true }),
    );
    const two = seen({ ...its, copies: ['NEW-88', 'NEW-088'] });
    expect(waysOf('new 88', two, { confirmed })).toEqual(ways(['new 88']));
  });
  it('leaves the rows of another record alone to its end, also if a copy brings the ID by then', () => {
    const confirmed = ways(['00123'], { stray: true });
    for (const copies of [['123'], ['123', '00123'], []])
      expect(waysOf('00123', seen({ copies }), { ...erased(['00123']), confirmed })).toEqual(confirmed);
  });
  it('that begins again takes what was blocked, whatever is left of it', () => {
    // The other one of two is alone in the copies by now
    const two = seen({ copies: ['C-7'], sent: known('C-07') });
    expect(waysOf('C-07', two, { ...erased(['C-07']), confirmed: ways(['C-07']) })).toEqual(ways(['C-07']));
    const confirmed = ways(['00123', '123']);
    // Its scores are gone, but not yet the files of the runs that they came from
    for (const copies of [['123'], []])
      expect(
        waysOf('00123', seen({ copies, sent: fresh('00123') }), { ...erased(['123', '00123']), confirmed }),
      ).toEqual(confirmed);
    const every = ways(['new 77'], { every: true });
    expect(
      waysOf('new 77', seen({ kept: ['NEW-77'] }), { ...erased(['new 77'], ['new77']), confirmed: every }),
    ).toEqual(ways(['new 77', 'NEW-77'], { every: true }));
  });
});
