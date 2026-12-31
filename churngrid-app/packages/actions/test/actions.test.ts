import { type Fault, newId, type Role } from '@churngrid/contract';
import type { Tenant } from '@churngrid/db';
import { read } from '@churngrid/ledger';
import { ACTOR, makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Actions, type NewActions } from '../src/index.ts';
import { makeScored, type Scored } from './scored.ts';

let t: TestDatabase;
let actions: Actions;
let who: Required<Tenant>;
let scored: ReturnType<typeof makeScored>;
let goal: string;
let [marta, priya, viewer] = ['', '', ''];
const CLIENTS: Scored[] = [
  { id: 'C-1', name: 'Alderfield Joinery', owner: 'Priya Nand', chance: 0.6 },
  { id: 'C-2', name: 'Brindle Legal', owner: 'Somebody Else', chance: 0.3 },
  { id: 'C-3', chance: 0.1 },
];
const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/London' });

beforeAll(async () => {
  t = await startDatabase();
  actions = new Actions({ db: t.db });
});
afterAll(() => t?.stop());
beforeEach(async () => {
  const place = await makeTenant(t.db);
  const member = async (name: string, role: Role, status = 'active') => {
    const id = newId('user');
    await t.asAdmin(async (sql) => {
      await sql`insert into churngrid.users (id, email, name) values (${id}, ${`${id.toLowerCase()}@harbour.example`}, ${name})`;
      await sql`insert into churngrid.memberships (org_id, user_id, role, status) values (${place.orgId}, ${id}, ${role}, ${status})`;
    });
    return id;
  };
  [marta, priya, viewer] = [
    await member('Marta Ellis', 'owner'),
    await member('Priya Nand', 'manager'),
    await member('Vic Tor', 'viewer'),
  ];
  await member('Gone Away', 'admin', 'suspended');
  who = { ...place, actor: { ...ACTOR, id: marta } };
  scored = makeScored(t.db, who);
  goal = await scored.goal;
});

const form = (more: Partial<NewActions> = {}): NewActions => ({
  goal,
  records: ['C-1'],
  kind: 'call',
  owner: marta,
  due: inDays(7),
  note: '',
  ...more,
});
const names = () => ({ [marta]: 'Marta Ellis', [priya]: 'Priya Nand', [viewer]: 'Vic Tor' });
const create = (more: Partial<NewActions> = {}) => actions.create(who, form(more), names());
const list = (more: Partial<Parameters<Actions['list']>[1]> = {}, tenant = who) =>
  actions.list(tenant, { goal, show: 'open', mine: false, page: 0, ...more });
const only = async () => {
  const [action] = (await list({ show: 'all' })).actions;
  if (!action) throw new Error('No action');
  return action;
};
/** The action as the newest page shows it. */
const seen = async () => {
  const { id, changes } = await only();
  return { action: id, changes };
};
const why = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (e: Fault) => e.errors[0]?.message ?? e.message,
  );
const entries = async () => (await t.db.withTenant(who, (tx) => read(tx))).filter((e) => e.type.startsWith('action.'));
const trail = async () => (await entries()).map((e) => e.text);

describe('an action', () => {
  it('keeps the score that prompted it, whatever is scored later', async () => {
    await scored.run(CLIENTS);
    await create({ note: 'Bring the service lead.' });
    await scored.run([{ id: 'C-1', name: 'Alderfield Joiners Ltd', chance: 0.05 }], new Date(Date.now() + 1000));
    expect(await list()).toMatchObject({
      scored: true,
      found: 1,
      counts: { open: 1, done: 0 },
      actions: [
        {
          record: 'C-1',
          // What it is called now, and the chance that it was made for
          name: 'Alderfield Joiners Ltd',
          chance: 0.6,
          version: 1,
          tested: true,
          person: marta,
          note: 'Bring the service lead.',
          status: 'todo',
          overdue: false,
        },
      ],
    });
  });
  it('goes from to do to done and back, and each step is written down without a name', async () => {
    await scored.run(CLIENTS);
    await create();
    await actions.start(who, await seen());
    expect(await why(actions.start(who, await seen()))).toMatch(/started already/);
    await actions.finish(who, { ...(await seen()), outcome: 'early', on: inDays(-3) });
    expect(await only()).toMatchObject({ status: 'done', outcome: 'early', doneOn: inDays(-3) });
    expect((await list()).found).toBe(0);
    // Months later it is known what came of it, and the day of the contact is still the same
    await actions.finish(who, { ...(await seen()), outcome: 'stayed', on: inDays(-3) });
    expect((await list({ show: 'done' })).all).toEqual({ open: 0, overdue: 0, stayed: 1, left: 0 });
    await actions.reopen(who, await seen());
    expect(await why(actions.reopen(who, await seen()))).toMatch(/open already/);
    expect(await only()).toMatchObject({ status: 'todo', outcome: null, doneOn: null });
    const said = (await trail()).toSorted();
    expect(said).toEqual(
      [
        'Action created: Call the client',
        'Action started',
        'Action finished: too early to say',
        'Outcome changed: stayed',
        'Action reopened',
      ].toSorted(),
    );
    expect(said.join()).not.toContain('Alderfield');
    expect((await entries()).find((e) => e.text === 'Outcome changed: stayed')?.detail).toEqual({
      before: { outcome: 'early' },
      after: { outcome: 'stayed' },
      note_changed: false,
    });
  });
  it('is never changed by somebody who has not seen how it is now', async () => {
    await scored.run(CLIENTS);
    await create();
    const old = await seen();
    const { kind, due, person: owner } = await only();
    await actions.change(who, { ...old, kind, due, owner, note: 'Ask for Sam at Alderfield.' });
    for (const work of [
      () => actions.change(who, { ...old, kind, owner, due: inDays(9), note: '' }),
      () => actions.start(who, old),
      () => actions.finish(who, { ...old, outcome: 'early', on: inDays(0) }),
      () => actions.remove(who, old),
    ])
      expect(await why(work())).toMatch(/Somebody changed this action in the meantime/);
    expect(await only()).toMatchObject({ note: 'Ask for Sam at Alderfield.', status: 'todo', due });
    // That the note changed is written down, and not what it says
    const said = (await entries()).find((e) => e.type === 'action.changed');
    expect(said?.detail).toEqual({ before: {}, after: {}, note_changed: true });
    // Two at the same moment: one of them did it
    const now = await seen();
    const both = await Promise.all([
      why(actions.finish(who, { ...now, outcome: 'left', on: inDays(0) })),
      why(actions.finish(who, { ...now, outcome: 'stayed', on: inDays(0) })),
    ]);
    expect(both.filter((b) => b === 'done')).toHaveLength(1);
    // What somebody finished is a contact that was made, so its kind stays
    expect(await why(actions.change(who, { ...(await seen()), kind: 'price', due, owner, note: '' }))).toMatch(
      /Reopen it first/,
    );
  });
  it('can be removed when it was a mistake, but not once it is done', async () => {
    await scored.run(CLIENTS);
    await create();
    await actions.remove(who, await seen());
    expect((await list({ show: 'all' })).found).toBe(0);
    expect((await entries()).at(0)).toMatchObject({
      text: 'Action removed',
      detail: { before: { recordId: 'C-1', kind: 'call', owner: marta, status: 'todo' }, after: null },
    });
    await create();
    await actions.finish(who, { ...(await seen()), outcome: 'left', on: inDays(0) });
    expect(await why(actions.remove(who, await seen()))).toMatch(/Reopen it first/);
  });
  it('can only be given to somebody who works on actions, and never to be done before today', async () => {
    await scored.run(CLIENTS);
    for (const owner of [viewer, newId('user')])
      expect(await why(create({ owner }))).toBe('Choose somebody who can work on actions.');
    expect(await why(create({ due: inDays(-1) }))).toBe('Choose today or later.');
    expect(await why(create({ records: ['C-1', 'C-9'] }))).toBe('Choose a client that has a score.');
    await create();
    const { id } = await only();
    const change = { action: id, changes: 0, kind: 'price' as const, due: inDays(-1), note: 'Later', owner: viewer };
    expect(await why(actions.change(who, change))).toBe('Choose somebody who can work on actions.');
    expect(await why(actions.finish(who, { action: id, changes: 0, outcome: 'left', on: inDays(1) }))).toBe(
      'Choose today or earlier.',
    );
    // Whoever has it already may keep it, even after leaving the team
    await t.asAdmin((sql) => sql`update churngrid.memberships set role = 'viewer' where user_id = ${priya}`);
    await t.asAdmin((sql) => sql`update churngrid.actions set owner = ${priya} where id = ${id}`);
    await actions.change(who, { ...change, owner: priya });
    expect(await only()).toMatchObject({ kind: 'price', note: 'Later', person: priya, overdue: true });
  });
  it('is there only once at a time for the same thing', async () => {
    await scored.run(CLIENTS);
    expect(await Promise.all([create(), create()])).toEqual(
      expect.arrayContaining([
        { created: 1, already: 0, yours: 0 },
        { created: 0, already: 1, yours: 0 },
      ]),
    );
    await create({ kind: 'price' });
    const [first] = (await list()).actions.filter((a) => a.kind === 'price');
    if (!first) throw new Error('No action');
    const same = { action: first.id, changes: 0, kind: 'call' as const, due: inDays(1), note: '', owner: marta };
    expect(await why(actions.change(who, same))).toMatch(/same action open already/);
    // A finished one is not in the way of another, but then it cannot be opened again
    await actions.finish(who, { action: first.id, changes: 0, outcome: 'stayed', on: inDays(0) });
    await create({ kind: 'price' });
    expect(await why(actions.reopen(who, { action: first.id, changes: 1 }))).toMatch(/same action open already/);
  });
  it('can be made for many at once, each for its account manager', async () => {
    await scored.run(CLIENTS);
    await create({ records: ['C-3'] });
    const made = await create({ records: ['C-1', 'C-2', 'C-3', 'C-1'], owner: null });
    // Nobody in the organisation is called Somebody Else, so that one is for whoever asked
    expect(made).toEqual({ created: 2, already: 1, yours: 1 });
    const { actions: all } = await list();
    expect(Object.fromEntries(all.map((a) => [a.record, a.person]))).toEqual({
      'C-1': priya,
      'C-2': marta,
      'C-3': marta,
    });
    expect((await list({ mine: true })).counts.open).toBe(2);
    expect((await list({ record: 'C-1' })).found).toBe(1);
    expect(await trail()).toContain('2 actions created: Call the client');
  });
  it('comes with the most urgent first', async () => {
    await scored.run(CLIENTS);
    expect((await list()).people.toSorted()).toEqual([marta, priya].toSorted());
    await create({ records: ['C-1'], due: inDays(9) });
    await create({ records: ['C-2'], due: inDays(2) });
    await create({ records: ['C-3'], due: inDays(5) });
    expect((await list()).actions.map((a) => a.record)).toEqual(['C-2', 'C-3', 'C-1']);
    // What is late counts for everybody, whoever asks and whoever does it
    await t.asAdmin(
      (sql) => sql`update churngrid.actions set due = '2020-01-01', owner = ${priya} where record_id = 'C-3'`,
    );
    const { all, counts } = await list({ mine: true });
    expect(all).toMatchObject({ open: 3, overdue: 1 });
    expect(counts.open).toBe(2);
    // The rest are on the next page
    await scored.run(Array.from({ length: 16 }, (_, i) => ({ id: `D-${i}`, chance: 0.2 })));
    await create({ records: Array.from({ length: 16 }, (_, i) => `D-${i}`), due: inDays(20) });
    const pages = [await list(), await list({ page: 1 })];
    expect(pages.map((p) => [p.found, p.actions.length])).toEqual([
      [19, 15],
      [19, 4],
    ]);
    expect(new Set(pages.flatMap((p) => p.actions.map((a) => a.id))).size).toBe(19);
  });
  it('belongs to one workspace', async () => {
    await scored.run(CLIENTS);
    await create();
    const { id } = await only();
    // Of another organisation, and of the same one
    const beside = { ...who, workspaceId: newId('workspace') };
    await t.asAdmin(
      (sql) =>
        sql`insert into churngrid.workspaces (id, org_id, name) values (${beside.workspaceId}, ${who.orgId}, 'Second')`,
    );
    const old = { action: id, changes: 0 };
    for (const other of [await makeTenant(t.db, 'Tidewell Payroll'), beside]) {
      const theirs = await makeScored(t.db, other).goal;
      expect((await list({ goal: theirs, show: 'all' }, other)).found).toBe(0);
      expect(await why(list({ goal }, other))).not.toBe('done');
      expect(await why(actions.create(other, form(), names()))).not.toBe('done');
      for (const work of [
        () => actions.start(other, old),
        () => actions.reopen(other, old),
        () => actions.remove(other, old),
        () => actions.finish(other, { ...old, outcome: 'left', on: inDays(0) }),
        () => actions.change(other, { ...old, kind: 'call', due: inDays(0), note: '', owner: marta }),
      ])
        expect(await why(work())).toMatch(/no longer here/);
    }
  });
});
