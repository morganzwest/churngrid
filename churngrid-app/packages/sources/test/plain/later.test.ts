import { describe, expect, it } from 'vitest';
import { notCopied } from '../../src/later.ts';

async function* read(...ids: string[]) {
  yield* ids;
}
const told = (sent: string[], now: string[], before: string[] = []) => notCopied(sent, read(...now), read(...before));

describe('what a copy means for records that another system sent', () => {
  it('leaves those alone that no copy has', async () => {
    expect(await told(['NEW-9', 'C-1'], ['C-1', 'C-2'], ['C-1'])).toEqual({ stays: ['NEW-9'], goes: [] });
    expect(await told(['NEW-9'], [])).toEqual({ stays: ['NEW-9'], goes: [] });
  });
  it('knows one that is written another way', async () => {
    expect(await told(['new 009'], ['NEW-9'])).toEqual({ stays: [], goes: ['new 009'] });
    // 1-23 and 12-3 are two
    expect(await told(['1-23'], ['12-3'])).toEqual({ stays: ['1-23'], goes: [] });
  });
  it('takes the copy that has the very same ID, whatever else is like it', async () => {
    for (const now of [
      ['A-1', 'a1'],
      ['a1', 'A-1'],
    ])
      expect(await told(['A-1'], now, ['a 1'])).toEqual({ stays: [], goes: [] });
  });
  it('does not bring back one that has just left the source', async () => {
    expect(await told(['C-7', 'NEW-9'], ['C-1'], ['C-1', 'C-7'])).toEqual({ stays: ['NEW-9'], goes: ['C-7'] });
    expect(await told(['c 7'], [], ['C-7'])).toEqual({ stays: [], goes: ['c 7'] });
  });
});
