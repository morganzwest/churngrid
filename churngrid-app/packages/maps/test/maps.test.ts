/** The Data map page with everything behind it: the database, storage, the worker and the real reader. */
import { schema } from '@churngrid/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fault, looked, send, settled, trail, type Workspace } from '../../sources/test/start.ts';
import { COLUMNS, calls, clients, csv, startMaps } from './start.ts';

let a: Awaited<ReturnType<typeof startMaps>>;
beforeAll(async () => {
  a = await startMaps();
});
afterAll(() => a?.stop());

describe('one map from the first suggestion to the third version', () => {
  let who: Workspace;
  let goal: string;
  let main: string;
  let call: string;
  let callSource: string;
  let mainSource: string;
  it('starts with a suggestion', async () => {
    ({ who, goal } = await a.newcomer());
    const added = await Promise.all([
      a.add(who, 'Clients', COLUMNS, clients),
      a.add(who, 'Calls', ['Called on', 'Company', 'Kind'], calls),
    ]);
    [{ table: main, source: mainSource }, { table: call, source: callSource }] = added;
    await a.maps.suggest(who, { goal });
    await a.ready(who);
  });

  it('sorts the names, and takes only what a person approves', async () => {
    const { counts, same, names } = await a.maps.names(who, { table: call, state: 'wait', page: 0 });
    expect({ counts, same }).toEqual({ counts: { yes: 0, no: 1, wait: 42, found: 0 }, same: 41 });
    expect(names[0]).toMatchObject({ name: 'Birchalderr', close: 'close' });
    const found = await a.maps.names(who, { table: call, state: 'wait', page: 0, search: ' ALDERR' });
    expect({ total: found.total, names: found.names.map((n) => n.name) }).toEqual({ total: 1, names: ['Birchalderr'] });
    expect(names).toHaveLength(20);
    expect(await a.maps.approveSame(who, await a.naming(who, goal, call))).toEqual({ approved: 41 });
    await a.maps.decide(who, { ...(await a.naming(who, goal, call)), name: 'Birchalderr', record: null });
    const by = (await a.maps.records(who, { search: 'c-1007' })).records;
    expect(by).toEqual([{ id: 'C-1007', name: 'Hazelalder Ltd' }]);
    await a.maps.decide(who, { ...(await a.naming(who, goal, call)), name: 'Zzyzx Quarry', record: 'C-1059' });
    const after = await a.maps.names(who, { table: call, state: 'yes', page: 0 });
    expect(after.counts).toEqual({ yes: 42, no: 1, wait: 0, found: 42 });
    // Linked by hand to one that was never suggested, still shown by its name, and first because it came last
    expect(after.names[0]).toMatchObject({ name: 'Zzyzx Quarry', record: 'Juniperfern Ltd' });
  });
  it('knows no record and no name that is not there', async () => {
    const no = await a.naming(who, goal, call);
    expect(await fault(a.maps.decide(who, { ...no, name: 'Birchalderr', record: 'C-9' }))).toMatch('no longer here');
    expect(await fault(a.maps.decide(who, { ...no, name: 'Nobody', record: 'C-1001' }))).toMatch('no longer here');
    expect(await fault(a.maps.decide(who, { ...no, table: main, name: 'x', record: null }))).toMatch('no longer here');
  });
  it('saves a version with a note, and says in the trail what was decided without a name', async () => {
    expect(await fault(a.maps.save(who, { goal, note: ' ' }))).toBe('Say in a few words what changed.');
    expect(await a.maps.save(who, { goal, note: 'First data map' })).toEqual({ number: 1 });
    const page = await a.ready(who);
    expect(page).toMatchObject({ version: { number: 1, note: 'First data map' }, draft: null, changed: [] });
    const entries = await trail(a.s, who);
    expect(entries.slice(0, 2)).toEqual([
      'Names decided for data map v1: 42 approved, 1 not a match, 0 taken back',
      'Data map v1 saved',
    ]);
    // From the next copy on, each table is split up by what says whose row it is
    const keys = await a.s.t.db.withTenant(who, (tx) =>
      tx.select({ key: schema.sourceTables.key }).from(schema.sourceTables),
    );
    expect(keys.map((k) => k.key).sort()).toEqual(['Client ID', 'Company']);
    expect(await fault(a.maps.save(who, { goal, note: 'Again' }))).toBe('Nothing has changed since the last version.');
  });
  it('keeps changes in a draft that everybody shares, and can throw them away', async () => {
    await a.maps.change(who, { goal, change: { set: 'use', column: 'Monthly Fee', use: 'show' } });
    await a.maps.undo(who, { ...(await a.naming(who, goal, call)), name: 'Zzyzx Quarry' });
    const page = await a.ready(who);
    expect(page.changed).toEqual([
      expect.objectContaining({ setting: 'Join: Calls', after: expect.stringContaining('41 approved') }),
      { setting: 'Column: Monthly Fee', before: 'Used', after: 'Shown only' },
    ]);
    expect(page.joins[call]?.counted?.names).toEqual({ yes: 41, no: 2, wait: 0, found: 41 });
    await a.maps.discard(who, { goal });
    const back = await a.ready(who);
    expect(back).toMatchObject({ draft: null, changed: [] });
    expect(back.joins[call]?.counted?.names?.yes).toBe(42);
  });
  it('is no draft any more once everything is as it was', async () => {
    const set = (use: 'use' | 'show') =>
      a.maps.change(who, { goal, change: { set: 'use', column: 'Accounts Ref', use } });
    const before = (await a.maps.page(who)).map?.columns.find((c) => c.name === 'Accounts Ref')?.use;
    expect(before).toBe('show');
    await set('use');
    expect((await a.maps.page(who)).draft).not.toBeNull();
    await set('show');
    expect(await a.maps.page(who)).toMatchObject({ draft: null, changed: [] });
  });
  it('lets nobody save or throw away what somebody else changed in the meantime', async () => {
    const use = (use: 'use' | 'after') =>
      a.maps.change(who, { goal, change: { set: 'use', column: 'Accounts Ref', use } });
    await use('use');
    const seen = (await a.maps.page(who)).draft?.at;
    await use('after');
    const late = 'Somebody changed this draft after you opened it. Look at the changes, then try again.';
    expect(await fault(a.maps.save(who, { goal, note: 'Mine', seen }))).toBe(late);
    expect(await fault(a.maps.discard(who, { goal, seen }))).toBe(late);
    expect(await fault(a.maps.suggest(who, { goal, seen: null }))).toBe(late);
    await a.maps.discard(who, { goal, seen: (await a.maps.page(who)).draft?.at });
    expect((await a.maps.page(who)).draft).toBeNull();
  });
  it('keeps decisions about names with the ID they were made for', async () => {
    const id = (column: string) => a.maps.change(who, { goal, change: { set: 'id', column } });
    await id('Accounts Ref');
    const page = await a.ready(who);
    expect(page.map.id).toBe('Accounts Ref');
    // What was approved says which Client ID a name belongs to, and nothing about any other number
    expect(page.joins[call]?.counted?.names).toMatchObject({ yes: 0, wait: 42 });
    expect(page.others).toBe(43);
    await id('Client ID');
    expect((await a.ready(who)).joins[call]?.counted?.names).toMatchObject({ yes: 42, no: 1 });
    await id('Accounts Ref');
    await a.ready(who);
    await a.maps.save(who, { goal, note: 'By the number in accounts' });
    const { versions } = await a.maps.versions(who);
    expect(versions.map((v) => v.number)).toEqual([2, 1]);
    const { differences } = await a.maps.version(who, { number: 2, against: 1 });
    expect(differences).toContainEqual({ setting: 'ID', before: 'Client ID', after: 'Accounts Ref' });
  });
  it('restores an old version as a new one, with the decisions it was saved with', async () => {
    // Nobody has counted its rows lately, so it is a draft until they are counted again
    await a.s.t.db.withTenant(who, (tx) => tx.delete(schema.matchCounts));
    expect(await a.maps.restore(who, { goal, number: 1 })).toEqual({ number: null });
    expect((await a.ready(who)).joins[call]?.counted?.names).toMatchObject({ yes: 42, no: 1 });
    expect(await a.maps.restore(who, { goal, number: 1 })).toEqual({ number: 3 });
    const page = await a.ready(who);
    expect((await trail(a.s, who))[0]).toBe('Names decided for data map v3: 42 approved, 1 not a match, 0 taken back');
    expect(page.version).toMatchObject({ number: 3, note: 'Restored from v1' });
    expect(page.map.id).toBe('Client ID');
    expect(page.joins[call]?.counted?.names).toMatchObject({ yes: 42, no: 1 });
    expect((await a.maps.version(who, { number: 3, against: 1 })).differences).toEqual([]);
    expect((await a.maps.version(who, { number: 3 })).fingerprint).toBe(
      (await a.maps.version(who, { number: 1 })).fingerprint,
    );
    expect(await fault(a.maps.restore(who, { goal, number: 3 }))).toBe('This version is the one in use.');
  });
  it('does not let go of a source that the map uses, and says which columns it needs', async () => {
    expect(await fault(a.s.sources.remove(who, callSource))).toBe(
      'The data map of “Clients who may leave” uses this source. Change the map first, and then remove the source.',
    );
    const [table] = (await a.s.sources.one(who, mainSource)).tables;
    expect(table?.usedBy).toEqual([
      {
        question: 'Clients who may leave',
        columns: ['Client ID', 'Company Name', 'Client Since', 'Monthly Fee', 'Leaving Date'],
      },
    ]);
  });
  it('counts again after a new copy, and a new spelling waits for a person', async () => {
    const more = [...calls, ['2025-03-01', 'Cedar Alder', 'a'], ['2025-03-02', 'Cedar Alder', 'a']];
    const upload = await send(a.s, who, 'Calls.csv', csv(['Called on', 'Company', 'Kind'], more));
    await looked(a.s, who, upload);
    await a.s.sources.replace(who, { id: callSource, upload });
    await settled(a.s, who, callSource);
    const page = await a.ready(who);
    expect(page.joins[call]?.counted).toMatchObject({ rows: 45, names: { yes: 42, no: 1, wait: 1 } });
    expect((await a.maps.names(who, { table: call, state: 'wait', page: 0 })).names).toMatchObject([
      { name: 'Cedar Alder', rows: 2, close: 'close' },
    ]);
  });
  it('is out of reach of any other organisation', async () => {
    const { who: other, goal: own } = await a.newcomer();
    expect(await fault(a.maps.change(other, { goal, change: { set: 'use', column: 'Monthly Fee', use: 'use' } }))).toBe(
      'There is no such question.',
    );
    expect(await fault(a.maps.names(other, { table: call, state: 'yes', page: 0 }))).toMatch('no longer here');
    expect(await a.maps.page(other, own)).toMatchObject({ tables: [], map: null });
    expect(await a.maps.versions(other)).toEqual({ versions: [] });
  });
});
