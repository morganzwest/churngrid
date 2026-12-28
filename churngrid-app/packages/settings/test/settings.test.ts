import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newId, type Setting } from '@churngrid/contract';
import { schema, sql, type Tenant } from '@churngrid/db';
import { read } from '@churngrid/ledger';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dropDraft,
  FIRST,
  firstQuestion,
  goal,
  goals,
  heads,
  keepDraft,
  live,
  readDraft,
  save,
  version,
} from '../src/index.ts';

let t: TestDatabase;
let who: Required<Tenant>;
let id: string;
beforeAll(async () => {
  t = await startDatabase();
  who = await makeTenant(t.db);
  id = await t.db.withTenant(who, (tx) => firstQuestion(tx, who));
});
afterAll(() => t?.stop());
const code = (work: Promise<unknown>) =>
  work.then(
    () => 'allowed',
    (e) => e.cause?.code ?? e.message,
  );

const table = newId('table');
const map = (more: Partial<Setting<'map'>['map']> = {}): Setting<'map'> => ({
  map: {
    main: table,
    id: 'Client ID',
    name: null,
    owner: null,
    start: 'Client Since',
    term: null,
    money: null,
    outcome: { kind: 'date', column: 'Leaving Date', at: null },
    columns: [{ name: 'Client ID', use: 'show' }],
    joins: [],
    ...more,
  },
  names: null,
});

describe('a workspace', () => {
  it('asks its first question from the start', async () => {
    await t.db.withTenant(who, async (tx) => {
      expect(await goals(tx)).toEqual([{ id, question: FIRST.question }]);
      expect(await goal(tx)).toEqual({ id, question: FIRST.question });
      for (const kind of ['question', 'bands', 'policy'] as const)
        expect(await live(tx, id, kind)).toMatchObject({ number: 1, body: FIRST[kind], person: 'usr_test' });
      expect((await read(tx, {}, 10)).map((e) => [e.type, e.text])).toEqual([
        ['goal.created', 'Question added: Clients who may leave'],
      ]);
    });
  });
  it('has the same one when it was there before there were questions', async () => {
    const old = await makeTenant(t.db, 'Tidewell Payroll');
    const all = readFileSync(join(import.meta.dirname, '../../db/migrations/0014_questions.sql'), 'utf8');
    await t.asAdmin((admin) => admin.unsafe(all.slice(all.indexOf('-- Workspaces that are here already'))));
    await t.db.withTenant(old, async (tx) => {
      const [made] = await goals(tx);
      expect(made).toEqual({ id: old.workspaceId.replace('ws_', 'goal_'), question: FIRST.question });
      for (const kind of ['question', 'bands', 'policy'] as const) {
        const [theirs, ours] = [await live(tx, made?.id ?? '', kind), FIRST[kind]];
        expect(theirs?.body).toEqual(ours);
        expect(theirs?.fingerprint).toBe(await fingerprint(kind));
      }
    });
    // And whoever has one keeps it
    expect(await t.db.withTenant(who, goals)).toHaveLength(1);
  });
  const fingerprint = (kind: 'question' | 'bands' | 'policy') =>
    t.db.withTenant(who, async (tx) => (await version(tx, id, kind, 1))?.fingerprint);
});

describe('versions', () => {
  it('count up, keep what they said, and say so in the trail', async () => {
    await t.db.withTenant(who, async (tx) => {
      expect(await live(tx, id, 'map')).toBeNull();
      expect(await save(tx, who, id, 'map', { body: map(), note: ' First data map ' })).toBe(1);
      expect(await save(tx, who, id, 'map', { body: map({ start: null }), note: 'No start for Acme Ltd' })).toBe(2);
      expect(await save(tx, who, id, 'map', { body: map(), note: 'Back again' })).toBe(3);
      const [three, two, one] = await heads(tx, id, 'map');
      expect([three, two, one].map((v) => [v?.number, v?.note])).toEqual([
        [3, 'Back again'],
        [2, 'No start for Acme Ltd'],
        [1, 'First data map'],
      ]);
      // The same contents have the same fingerprint
      expect(one?.fingerprint).toBe(three?.fingerprint);
      expect(one?.fingerprint).not.toBe(two?.fingerprint);
      expect((await version(tx, id, 'map', 2))?.body).toEqual(map({ start: null }));
      expect(await version(tx, id, 'map', 4)).toBeNull();
      const trail = await read(tx, {}, 10);
      expect(trail[0]).toMatchObject({ type: 'map.saved', text: 'Data map v3 saved', goal: id, ref: 'map v3' });
      expect(JSON.stringify(trail)).not.toContain('Acme');
    });
  });
  it('need a note', async () => {
    for (const note of ['', '  ', 'x'.repeat(401)])
      await expect(
        t.db.withTenant(who, (tx) => save(tx, who, id, 'bands', { body: FIRST.bands, note })),
      ).rejects.toMatchObject({ errors: [{ field: 'note' }] });
  });
  it('cannot be changed or taken away by the application', async () => {
    expect(await code(t.db.withTenant(who, (tx) => tx.update(schema.settingVersions).set({ note: 'x' })))).toBe(
      '42501',
    );
    expect(await code(t.db.withTenant(who, (tx) => tx.delete(schema.settingVersions)))).toBe('42501');
    expect(await code(t.db.withTenant(who, (tx) => tx.delete(schema.goals)))).toBe('42501');
  });
  it('are not lost when two people save at once', async () => {
    const both = await Promise.allSettled(
      ['one', 'two'].map((note) =>
        t.db.withTenant(who, async (tx) => {
          const number = await save(tx, who, id, 'policy', { body: FIRST.policy, note });
          await tx.execute(sql`select pg_sleep(0.1)`);
          return number;
        }),
      ),
    );
    const saved = both.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    expect(new Set(saved).size).toBe(saved.length);
    expect((await t.db.withTenant(who, (tx) => heads(tx, id, 'policy')))[0]?.number).toBe(1 + saved.length);
  });
  it('belong to one workspace', async () => {
    const other = await makeTenant(t.db, 'Brightmoor Cleaning');
    await t.db.withTenant(other, async (tx) => {
      expect(await goals(tx)).toEqual([]);
      await expect(goal(tx, id)).rejects.toMatchObject({ kind: 'not-found' });
      expect(await version(tx, id, 'map', 1)).toBeNull();
    });
    const plant = t.db.withTenant(other, (tx) => save(tx, other, id, 'bands', { body: FIRST.bands, note: 'Planted' }));
    // The question is not in this workspace, so there is nothing for the version to belong to
    expect(await code(plant)).toBe('23503');
  });
});

describe('a draft', () => {
  it('is kept until it is dropped, and is not a version', async () => {
    await t.db.withTenant(who, async (tx) => {
      const before = await live(tx, id, 'map');
      expect(await readDraft(tx, id, 'map')).toBeNull();
      await keepDraft(tx, who, id, 'map', map({ money: 'Monthly Fee' }));
      await keepDraft(tx, who, id, 'map', map({ money: 'Net' }));
      expect(await readDraft(tx, id, 'map')).toMatchObject({ body: map({ money: 'Net' }), person: 'usr_test' });
      expect(await live(tx, id, 'map')).toEqual(before);
      expect(await dropDraft(tx, id, 'map')).toBe(true);
      expect(await dropDraft(tx, id, 'map')).toBe(false);
    });
  });
});
