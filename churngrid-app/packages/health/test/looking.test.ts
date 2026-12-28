/** Reading a main table for its gaps, with made-up rows in place of a copy. */
import type { DataMap } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { Looking, type Main } from '../src/looking.ts';

type Row = Record<string, unknown>;
const map = (more = {}) =>
  ({
    ...{ id: 'ID', name: null, owner: null, start: 'Since', outcome: { kind: 'yes_no', column: 'Left', at: null } },
    ...more,
  }) as unknown as DataMap;
const table = (fingerprint = 'a', rows = 3) => ({ id: 'firms', fingerprint, rows }) as Main;
const tenant = (workspaceId = 'ws_1') => ({ orgId: 'org_1', workspaceId }) as never;
/** `open` is what each reading waits for. */
function looking(rows: Row[], open: Promise<unknown> = Promise.resolve()) {
  let reads = 0;
  const each = async function* () {
    reads += 1;
    await open;
    yield* rows;
  };
  return { looking: new Looking({ each } as never), reads: () => reads };
}
const rows: Row[] = [
  { ID: 'C-1', Since: '2020-01-01', Left: false, Seats: 4 },
  { ID: 'C-2', Since: '2020-01-01', Left: true, Seats: null },
  { ID: 'C-3', Since: '2020-01-01', Left: null, Seats: null },
  { ID: 'C-1', Since: '2019-01-01', Left: false, Seats: null },
];

describe('what is seen in the rows', () => {
  it('is about whoever has not left, by the row that a scoring run goes by', async () => {
    const at = (dedupes: boolean) => looking(rows).looking.at(tenant(), table(), map(), ['Seats'], dedupes);
    const seen = await at(true);
    expect([seen?.active, seen?.blank.get('Seats'), seen?.repeated]).toEqual([2, ['C-3'], ['C-1']]);
    // Without the step the last row of each counts, whatever it says
    expect((await at(false))?.blank.get('Seats')).toEqual(['C-1', 'C-3']);
  });
  it('is nothing for a table that is too large to read while somebody waits', async () => {
    const { looking: l, reads } = looking(rows);
    expect(await l.at(tenant(), table('a', 200_001), map(), ['Seats'], true)).toBeNull();
    const wide = Array.from({ length: 30 }, (_, n) => `c${n}`);
    expect(await l.at(tenant(), table('a', 200_000), map(), wide, true)).toBeNull();
    expect(reads()).toBe(0);
  });
});

describe('how often a table is read', () => {
  it('is once for everybody who asks about the same copy, and again for another workspace', async () => {
    const { looking: l, reads } = looking(rows);
    const at = (workspace?: string, copy?: string) => l.at(tenant(workspace), table(copy), map(), ['Seats'], true);
    const [one, two] = await Promise.all([at(), at()]);
    expect(two).toBe(one);
    expect(reads()).toBe(1);
    await at('ws_2');
    await at(undefined, 'b');
    expect(reads()).toBe(3);
  });
  it('is once also while many others wait, and what is long done is forgotten', async () => {
    let begin = () => {};
    const { looking: l, reads } = looking(
      rows,
      new Promise<void>((done) => {
        begin = done;
      }),
    );
    const all = () =>
      Promise.all(Array.from({ length: 30 }, (_, n) => l.at(tenant(`ws_${n}`), table(), map(), [], true)));
    const both = [all(), all()];
    begin();
    await Promise.all(both);
    expect(reads()).toBe(30);
    await l.at(tenant('ws_29'), table(), map(), [], true);
    expect(reads()).toBe(30);
    await l.at(tenant('ws_50'), table(), map(), [], true);
    await l.at(tenant('ws_0'), table(), map(), [], true);
    expect(reads()).toBe(32);
  });
});
