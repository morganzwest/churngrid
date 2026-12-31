import { randomBytes } from 'node:crypto';
import { newId } from '@churngrid/contract';
import { asc, schema } from '@churngrid/db';
import { read } from '@churngrid/ledger';
import { Notifications } from '@churngrid/notifications';
import type { Workspace } from '@churngrid/sources';
import { makeMember, startDatabase, type TestDatabase } from '@churngrid/testing';
import { LocalKey, Vault } from '@churngrid/vault';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fault } from '../../sources/test/start.ts';
import { GoingLive } from '../src/index.ts';
import { changesOf } from '../src/live.ts';
import { question } from './question.ts';

const { modelVersions, webhookCalls, webhooks } = schema;
let t: TestDatabase;
let goingLive: GoingLive;
/** What was told that a version went live. */
const told: string[] = [];
beforeAll(async () => {
  t = await startDatabase();
  goingLive = new GoingLive(t, async (_tx, _who, { version }) => void told.push(version));
});
afterAll(() => t?.stop());

const REASON = 'Finds more of them';
async function firm() {
  const q = await question(t.db);
  const colleague: Workspace = { ...q.who, actor: { ...q.who.actor, id: newId('user') } };
  const stages = async () =>
    (await t.db.withTenant(q.who, (tx) => tx.select().from(modelVersions).orderBy(asc(modelVersions.number)))).map(
      (v) => v.stage,
    );
  const changes = () => t.db.withTenant(q.who, (tx) => changesOf(tx, q.ours.goalId));
  const trail = async () => (await t.db.withTenant(q.who, (tx) => read(tx, {}, 50))).map((e) => e.text);
  const form = (number: number, seen: number | null = null) => ({ goal: q.ours.goalId, number, seen, approval: false });
  return { ...q, me: q.who, colleague, stages, changes, trail, form };
}

it('puts a version live with a reason, replaces it, and goes back', async () => {
  const f = await firm();
  const ids = [await f.add('good'), await f.add('useful'), await f.add('guessing')];
  const { orgId, workspaceId } = f.me;
  await t.db.withTenant(f.me, async (tx) => {
    const secret = await new Vault(new LocalKey(randomBytes(32))).seal(tx, f.me, 'webhook.secret', 'made up');
    const url = 'https://hooks.harbour.example/churngrid';
    await tx.insert(webhooks).values({ id: newId('webhook'), orgId, workspaceId, url, events: ['model.live'], secret });
  });
  expect(await fault(goingLive.put(f.me, { ...f.form(1), reason: ' better  ' }))).toContain('at least a few words');
  expect(await fault(goingLive.put(f.me, { ...f.form(1), reason: 'OK 👍👍👍' }))).toContain('at least a few words');
  expect(await fault(goingLive.put(f.me, { ...f.form(3), reason: REASON }))).toContain('no better than guessing');
  expect(await fault(goingLive.put(f.me, { ...f.form(9), reason: REASON }))).toContain('no longer here');
  expect(await goingLive.put(f.me, { ...f.form(1), reason: REASON })).toEqual({ live: true });
  expect(await fault(goingLive.put(f.me, { ...f.form(1, 1), reason: REASON }))).toContain('live already');

  // Somebody whose page is from before sees first what is live now
  expect(await fault(goingLive.put(f.me, { ...f.form(2), reason: REASON }))).toContain('Version 1 went live after');
  await goingLive.put(f.me, { ...f.form(2, 1), reason: REASON });
  expect(await f.stages()).toEqual(['retired', 'live', 'candidate']);
  await goingLive.put(f.me, { ...f.form(1, 2), reason: 'Version 2 was wrong about new clients' });
  expect(await f.stages()).toEqual(['live', 'retired', 'candidate']);
  expect(told).toEqual([ids[0], ids[1], ids[0]]);
  expect((await f.changes()).map((c) => [c.version, c.state, c.reason])).toEqual([
    [1, 'live', 'Version 2 was wrong about new clients'],
    [2, 'live', REASON],
    [1, 'live', REASON],
  ]);
  // Other systems are told each time
  const calls = await t.db.withTenant(f.me, (tx) => tx.select().from(webhookCalls));
  expect(calls.map((c) => JSON.parse(c.body ?? '').data.model_version).sort()).toEqual([1, 1, 2]);
  expect(calls.map((c) => JSON.parse(c.body ?? '').data.model_tested)).toEqual([true, true, true]);
  // The reason may hold a name, so the trail does not repeat it
  const trail = await f.trail();
  expect(trail.filter((text) => text.startsWith('Version 1 is live'))).toEqual([
    'Version 1 is live again, with a written reason',
    'Version 1 is live, with a written reason',
  ]);
  expect(trail.join()).not.toContain('new clients');
});

it('puts one live that nobody could test only once that is confirmed, and says so in the trail (FR-183)', async () => {
  const f = await firm();
  const notifications = new Notifications(t);
  const decides = await makeMember(t, f.me.orgId, 'owner');
  const boss: Workspace = { ...f.me, actor: { ...f.me.actor, id: decides } };
  await f.add('too_few');
  await f.add('good');
  const form = { ...f.form(1), reason: REASON };
  // Both at once, so that nobody has to press twice to hear of the second
  await expect(goingLive.put(f.me, { ...form, reason: 'Yes' })).rejects.toMatchObject({
    errors: [{ field: 'reason' }, { field: 'untested', message: 'Tick this to confirm it.' }],
  });
  await expect(goingLive.put(f.me, { ...form, untested: false })).rejects.toMatchObject({
    errors: [{ field: 'untested' }],
  });
  expect(await f.stages()).toEqual(['candidate', 'candidate']);
  expect(await goingLive.put(f.me, { ...form, untested: true })).toEqual({ live: true });
  await goingLive.put(f.me, { ...f.form(2, 1), reason: REASON });

  // Going back to it is no different, and the second person hears of it before they look
  await goingLive.needApproval(f.me, { on: true });
  expect(await fault(goingLive.put(f.me, { ...f.form(1, 2), reason: REASON }))).toBe('Tick this to confirm it.');
  expect(await goingLive.put(f.me, { ...f.form(1, 2), reason: REASON, untested: true })).toEqual({ live: false });
  const [note] = (await notifications.list(boss, 'owner')).notes;
  expect(note).toMatchObject({ kind: 'model.asked.untested', about: '1', read: false });
  await goingLive.approve(boss, f.form(1, 2));
  expect((await notifications.list(boss, 'owner')).notes[0]).toMatchObject({ read: true });
  const confirmed = 'Nobody could test it, and that was confirmed';
  expect((await f.trail()).filter((text) => /version [12]( is live|$|\. )/i.test(text))).toEqual([
    `Version 1 is live again, with a written reason. ${confirmed}`,
    'Approved version 1',
    `Approval asked for version 1. ${confirmed}`,
    'Version 2 is live, with a written reason',
    `Version 1 is live, with a written reason. ${confirmed}`,
  ]);
});

it('leaves one version live when two people press at once', async () => {
  const f = await firm();
  await f.add('good');
  await f.add('good');
  const both = await Promise.allSettled([
    goingLive.put(f.me, { ...f.form(1), reason: REASON }),
    goingLive.put(f.colleague, { ...f.form(2), reason: REASON }),
  ]);
  expect(both.map((b) => b.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect((await f.stages()).sort()).toEqual(['candidate', 'live']);
  expect(await f.changes()).toHaveLength(1);
});

it('puts nothing live at once for somebody who was told that a second person would look', async () => {
  const f = await firm();
  await f.add('good');
  const form = { ...f.form(1), approval: true, reason: REASON };
  expect(await fault(goingLive.put(f.me, form))).toContain('no longer asked for');
  expect(await f.stages()).toEqual(['candidate']);
  await goingLive.needApproval(f.me, { on: true });
  expect(await goingLive.put(f.me, form)).toEqual({ live: false });
});

it('waits for a second person, who is never the one who asked', async () => {
  const f = await firm();
  await f.add('good');
  await f.add('good');
  await goingLive.put(f.me, { ...f.form(1), reason: REASON });
  await goingLive.needApproval(f.me, { on: true });
  await goingLive.needApproval(f.me, { on: true });
  expect((await f.trail()).filter((text) => text.startsWith('A second person'))).toHaveLength(1);

  expect(await goingLive.put(f.me, { ...f.form(2, 1), reason: REASON })).toEqual({ live: false });
  expect(await f.stages()).toEqual(['live', 'waiting']);
  expect(await fault(goingLive.put(f.colleague, { ...f.form(2, 1), reason: REASON }))).toContain(
    'waiting for approval',
  );
  expect(await fault(goingLive.approve(f.me, f.form(2, 1)))).toContain('A different person');
  // Nor when the workspace stops asking for one in the meantime
  await goingLive.needApproval(f.me, { on: false });
  expect(await fault(goingLive.approve(f.me, f.form(2, 1)))).toContain('A different person');
  await goingLive.needApproval(f.me, { on: true });
  expect(await fault(goingLive.withdraw(f.colleague, f.form(2)))).toContain('Only the person who asked');
  expect(await fault(goingLive.refuse(f.me, { ...f.form(2), reason: 'No' }))).toContain('withdraw');

  await goingLive.withdraw(f.me, f.form(2));
  expect(await f.stages()).toEqual(['live', 'candidate']);
  expect(await fault(goingLive.approve(f.colleague, f.form(2, 1)))).toContain('Nobody is waiting');
  await goingLive.put(f.me, { ...f.form(2, 1), reason: REASON });
  expect(await fault(goingLive.refuse(f.colleague, { ...f.form(2), reason: ' ' }))).toBe('Say why.');
  await goingLive.refuse(f.colleague, { ...f.form(2), reason: 'Too few in the test' });
  expect(await f.stages()).toEqual(['live', 'candidate']);
  await goingLive.put(f.me, { ...f.form(2, 1), reason: REASON });
  expect(await fault(goingLive.approve(f.colleague, f.form(2)))).toContain('Version 1 went live after');
  await goingLive.approve(f.colleague, f.form(2, 1));
  expect(await fault(goingLive.refuse(f.colleague, { ...f.form(2), reason: 'Too late' }))).toContain(
    'Nobody is waiting',
  );
  const changes = await f.changes();
  expect(changes.map((c) => c.state)).toEqual(['live', 'refused', 'withdrawn', 'live']);
  expect(changes[0]).toMatchObject({ person: f.me.actor.id, decided: { person: f.colleague.actor.id } });
  expect(await f.trail()).toEqual(expect.arrayContaining(['Approved version 2', 'Refused version 2']));

  // An old one goes back the same way, and is what it was again when it is refused
  await goingLive.put(f.me, { ...f.form(1, 2), reason: REASON });
  await goingLive.refuse(f.colleague, { ...f.form(1), reason: 'Not needed' });
  expect(await f.stages()).toEqual(['retired', 'live']);
});

it('tells those who can approve, and then whoever asked', async () => {
  const f = await firm();
  const notifications = new Notifications(t);
  const [asks, decides] = [await makeMember(t, f.me.orgId, 'admin'), await makeMember(t, f.me.orgId, 'owner')];
  const as = (id: string): Workspace => ({ ...f.me, actor: { ...f.me.actor, id } });
  const told = async (id: string) =>
    (await notifications.list(as(id), 'owner')).notes.map((n) => [n.kind, n.about, n.person, n.read]);
  await f.add('good');
  await goingLive.needApproval(f.me, { on: true });
  const ask = () => goingLive.put(as(asks), { ...f.form(1), reason: REASON });
  await ask();
  expect(await told(asks)).toEqual([]);
  expect(await told(decides)).toEqual([['model.asked', '1', asks, false]]);
  await goingLive.withdraw(as(asks), f.form(1));
  expect(await told(decides)).toEqual([['model.asked', '1', asks, true]]);
  await ask();
  await goingLive.refuse(as(decides), { ...f.form(1), reason: 'Too few in the test' });
  expect(await told(asks)).toEqual([['model.refused', '1', decides, false]]);
  await ask();
  await goingLive.approve(as(decides), f.form(1));
  expect((await told(asks))[0]).toEqual(['model.approved', '1', decides, false]);
  expect((await told(decides)).map(([, , , read]) => read)).toEqual([true, true, true]);
});

it('is nobody’s from another organisation', async () => {
  const [f, other] = [await firm(), await firm()];
  await f.add('good');
  await other.add('good');
  expect(await fault(goingLive.put(other.me, { ...f.form(1), reason: REASON }))).toContain('no such question');
  await goingLive.needApproval(other.me, { on: true });
  expect(await goingLive.put(f.me, { ...f.form(1), reason: REASON })).toEqual({ live: true });
  expect(await other.stages()).toEqual(['candidate']);
});
