import { describe, expect, it } from 'vitest';
import { placeOf, without, withoutSpellings } from '../../src/words.ts';

describe('what somebody wrote', () => {
  it.each([
    ['After the talk with Harbour IT Support', ['Harbour IT Support'], 'After the talk with [erased]'],
    ['harbour  it support left, C-0104 too', ['Harbour IT Support', 'C-0104'], '[erased] left, [erased] too'],
    ['Ashford is not Ash.', ['Ash'], 'Ashford is not [erased].'],
    ['Better by 12 points', ['12'], 'Better by 12 points'],
    ['12', ['12'], '[erased]'],
    ['Zoë & Łódź (Ltd) wrote', ['Zoë & Łódź (Ltd)'], '[erased] wrote'],
    ['Nothing about anybody', [' ', ''], 'Nothing about anybody'],
  ])('%s', (text, words, left) => expect(without(text, words)).toBe(left));

  it('takes only the spellings of that record out of a recipe', () => {
    const fix = [
      { was: 'harbour it', becomes: 'Harbour IT Support', suggested: 'Harbour IT Support' },
      { was: 'tidewel', becomes: 'Tidewell' },
    ];
    const body = {
      steps: [
        { kind: 'dedupe', table: 'clients' },
        { kind: 'spellings', table: 'clients', column: 'name', fix },
        // A sector can be called the same
        { kind: 'spellings', table: 'clients', column: 'sector', fix },
      ],
    };
    const names = new Set([placeOf('clients', 'name')]);
    const { steps } = withoutSpellings(body, ['Harbour IT Support'], names) ?? {};
    expect(steps?.map((s) => s.fix)).toEqual([undefined, [fix[1]], fix]);
    expect(withoutSpellings(body, ['Somebody else'], names)).toBeUndefined();
    expect(withoutSpellings(body, ['Harbour IT Support'], new Set())).toBeUndefined();
  });
});
