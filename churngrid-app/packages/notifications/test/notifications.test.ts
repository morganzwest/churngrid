/** Who is told, what they see and what is emailed (T9.5), with real rows in PostgreSQL and a made-up mailbox. */
import { NOTICES, type NoticeKind, type Role } from '@churngrid/contract';
import type { Tenant } from '@churngrid/db';
import { read as trail } from '@churngrid/ledger';
import { firstQuestion } from '@churngrid/settings';
import { makeMember, makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Notifications, over, sendDue, tell, tidy } from '../src/index.ts';

const ADDRESS = 'https://churngrid.example';
let t: TestDatabase;
let notifications: Notifications;
let harbour: Required<Tenant>;
let box: { to: string; subject: string; text: string }[];
beforeAll(async () => {
  t = await startDatabase();
  notifications = new Notifications({ db: t.db });
});
afterAll(() => t?.stop());
beforeEach(async () => {
  harbour = await makeTenant(t.db);
  box = [];
  // What an earlier test left waiting is not this one's
  await t.asAdmin((admin) => admin`delete from churngrid.notifications`);
});

const member = async (role: Role): Promise<Required<Tenant>> => ({
  ...harbour,
  actor: { kind: 'person', id: await makeMember(t, harbour.orgId, role), route: 'Console', address: null },
});
const say = (what: Parameters<typeof tell>[2], who = harbour) => t.db.withTenant(who, (tx) => tell(tx, who, what));
const done = (ref: string, ...kinds: NoticeKind[]) => t.db.withTenant(harbour, (tx) => over(tx, ref, ...kinds));
const idsOf = async (who: Required<Tenant>) => (await notifications.list(who, 'owner')).notes.map((n) => n.id);
const readAll = async (who: Required<Tenant>) => notifications.read(who, await idsOf(who));
const seen = async (who: Required<Tenant>, role: Role = 'owner') => {
  const { notes, unread } = await notifications.list(who, role);
  return { kinds: notes.map((n) => n.kind), unread };
};
/** Two minutes later, or as long as it takes. */
const later = (time = '2 minutes') =>
  t.asAdmin((admin) =>
    admin.unsafe(`update churngrid.notifications set mail_at = mail_at - interval '${time}',
                  created_at = created_at - interval '${time}'`),
  );
const send = (more: Partial<Parameters<typeof sendDue>[0]> = {}) =>
  sendDue({
    db: t.db,
    address: ADDRESS,
    reach: async (_, id) => ({ email: `${id}@harbour.example` }),
    send: async (mail) => void box.push(mail),
    ...more,
  });
const SOURCE = 'src_harbour';

describe('who is told', () => {
  it('is whoever may do something about it, and nobody else', async () => {
    const [owner, manager, viewer] = [await member('owner'), await member('manager'), await member('viewer')];
    await say({ kind: 'source.failed', ref: SOURCE });
    expect(await seen(owner)).toEqual({ kinds: ['source.failed'], unread: 1 });
    expect((await seen(manager, 'owner')).unread).toBe(0);
    expect((await seen(viewer, 'owner')).unread).toBe(0);
  });
  it('is one person when it is about something of theirs', async () => {
    const [owner, other] = [await member('owner'), await member('owner')];
    await say({ kind: 'model.ready', ref: 'mv_1', to: owner.actor.id });
    expect((await seen(owner)).unread).toBe(1);
    expect((await seen(other)).unread).toBe(0);
  });
  it('is not whoever did it', async () => {
    const [asks, decides] = [await member('owner'), await member('owner')];
    await say({ kind: 'model.asked', ref: 'mv_1', person: asks.actor.id }, asks);
    expect((await seen(asks)).unread).toBe(0);
    expect((await notifications.list(decides, 'owner')).notes).toMatchObject([{ person: asks.actor.id, read: false }]);
  });
  it('is not somebody who was suspended, or whose role has changed since', async () => {
    const [gone, owner] = [await member('admin'), await member('owner')];
    await t.asAdmin(
      (admin) => admin`update churngrid.memberships set status = 'suspended' where user_id = ${gone.actor.id}`,
    );
    await say({ kind: 'hook.paused', ref: 'whk_1' });
    expect((await seen(gone, 'admin')).unread).toBe(0);
    expect((await seen(owner, 'viewer')).unread).toBe(0);
    expect((await seen(owner)).unread).toBe(1);
  });
  it('is nobody in another workspace or organisation', async () => {
    const owner = await member('owner');
    const theirs = await makeTenant(t.db, 'Fernhill');
    await say({ kind: 'source.failed', ref: SOURCE });
    expect((await seen({ ...theirs, actor: owner.actor })).unread).toBe(0);
    await notifications.read({ ...theirs, actor: owner.actor }, await idsOf(owner));
    expect((await seen(owner)).unread).toBe(1);
  });
});

describe('the same thing twice', () => {
  it('is said once while it lasts, also when it was read, and again once it was put right', async () => {
    const owner = await member('owner');
    await say({ kind: 'source.failed', ref: SOURCE });
    await readAll(owner);
    await say({ kind: 'source.failed', ref: SOURCE });
    expect(await seen(owner)).toEqual({ kinds: ['source.failed'], unread: 0 });
    await done(SOURCE);
    await say({ kind: 'source.failed', ref: SOURCE });
    expect(await seen(owner)).toEqual({ kinds: ['source.failed', 'source.failed'], unread: 1 });
  });
  it('is said again for something that does not last, once the first was read', async () => {
    const owner = await member('owner');
    await say({ kind: 'names.waiting', ref: 'tbl_1' });
    await say({ kind: 'names.waiting', ref: 'tbl_1' });
    expect((await seen(owner)).kinds).toHaveLength(1);
    await readAll(owner);
    await say({ kind: 'names.waiting', ref: 'tbl_1' });
    expect(await seen(owner)).toEqual({ kinds: ['names.waiting', 'names.waiting'], unread: 1 });
  });
  it('stops asking when it is over, and leaves what does not last alone', async () => {
    const owner = await member('owner');
    await say({ kind: 'model.asked', ref: 'mv_1' });
    await say({ kind: 'model.ready', ref: 'mv_1', to: owner.actor.id });
    await done('mv_1');
    const { notes } = await notifications.list(owner, 'owner');
    expect(notes.filter((n) => !n.read).map((n) => n.kind)).toEqual(['model.ready']);
  });
  it('ends only what it is said to end', async () => {
    const owner = await member('owner');
    await say({ kind: 'source.failed', ref: SOURCE });
    await say({ kind: 'names.waiting', ref: 'tbl_1' });
    await done(SOURCE, 'source.changed');
    expect((await seen(owner)).unread).toBe(2);
    await done('tbl_1', 'names.waiting');
    expect((await seen(owner)).unread).toBe(1);
    await say({ kind: 'names.waiting', ref: 'tbl_1' });
    expect((await seen(owner)).unread).toBe(2);
  });
});

it('keeps two questions apart that use one table', async () => {
  const owner = await member('owner');
  const [first = '', second = ''] = await t.db.withTenant(harbour, async (tx) => [
    await firstQuestion(tx, harbour),
    await firstQuestion(tx, harbour),
  ]);
  for (const goal of [first, second, second]) await say({ kind: 'names.waiting', ref: 'tbl_1', goal });
  const goals = async () => (await notifications.list(owner, 'owner')).notes.filter((n) => !n.read).map((n) => n.goal);
  expect((await goals()).toSorted()).toEqual([first, second].toSorted());
  await t.db.withTenant(harbour, (tx) => over(tx, { ref: 'tbl_1', goal: first }, 'names.waiting'));
  expect(await goals()).toEqual([second]);
  await later();
  await send();
  // The link opens the one that it is about
  expect(box).toHaveLength(1);
  expect(box[0]?.text).toContain(`/map?question=${second}`);
  expect(box[0]?.text).not.toContain(first);
});

it('marks some as read, and only one’s own', async () => {
  const [me, other] = [await member('owner'), await member('owner')];
  await say({ kind: 'source.failed', ref: SOURCE });
  await say({ kind: 'hook.paused', ref: 'whk_1' });
  const [first] = (await notifications.list(me, 'owner')).notes;
  await notifications.read(other, [first?.id ?? '']);
  expect((await seen(me)).unread).toBe(2);
  await notifications.read(me, [first?.id ?? '']);
  expect((await seen(me)).unread).toBe(1);
  await readAll(me);
  expect([(await seen(me)).unread, (await seen(other)).unread]).toEqual([0, 2]);
});

describe('an email', () => {
  it('waits two minutes, says what it is about in general, and is sent once', async () => {
    const owner = await member('owner');
    await say({ kind: 'source.failed', ref: SOURCE });
    await send();
    expect(box).toEqual([]);
    await later();
    await send();
    expect(box).toEqual([
      {
        to: `${owner.actor.id}@harbour.example`,
        subject: 'The last sync of a source failed in ChurnGrid',
        text: `The last sync of a source failed. Nothing newer arrives until it works again. Its page says why.
${ADDRESS}/w/${harbour.workspaceId}/sources/${SOURCE}

The links only work after signing in. To stop or choose these emails, open Your account:
${ADDRESS}/account#emails

ChurnGrid
`,
      },
    ]);
    await later();
    await send();
    expect(box).toHaveLength(1);
    // It is still there to be read
    expect((await seen(owner)).unread).toBe(1);
  });
  it('is one for all that waits, with at most ten things in it', async () => {
    await member('owner');
    for (let i = 0; i < 12; i++) await say({ kind: 'source.failed', ref: `src_${i}` });
    await later();
    await send();
    expect(box).toHaveLength(1);
    expect(box[0]?.subject).toBe('12 things need a look in ChurnGrid');
    expect(box[0]?.text.match(/sources\/src_/g)).toHaveLength(10);
    expect(box[0]?.text).toContain('And 2 more in ChurnGrid.');
  });
  it('is not sent about what was read or put right by then', async () => {
    const owner = await member('owner');
    await say({ kind: 'source.failed', ref: SOURCE });
    await done(SOURCE);
    await say({ kind: 'names.waiting', ref: 'tbl_1' });
    await readAll(owner);
    await later();
    await send();
    expect(box).toEqual([]);
  });
  it('is not sent to somebody who does not want it, also when they said so a moment ago', async () => {
    const owner = await member('owner');
    await notifications.choose(owner, { group: 'sources', on: false });
    await say({ kind: 'source.failed', ref: SOURCE });
    await say({ kind: 'names.waiting', ref: 'tbl_1' });
    await notifications.choose(owner, { group: 'names', on: false });
    await later();
    await send();
    expect(box).toEqual([]);
    expect((await seen(owner)).unread).toBe(2);
  });
  it('is not sent to somebody who left, may no longer do anything about it or cannot be reached', async () => {
    const [left, viewer] = [await member('admin'), await member('admin')];
    await say({ kind: 'source.failed', ref: SOURCE });
    await t.asAdmin(async (admin) => {
      await admin`delete from churngrid.memberships where user_id = ${left.actor.id}`;
      await admin`update churngrid.memberships set role = 'viewer' where user_id = ${viewer.actor.id}`;
    });
    await member('admin');
    await say({ kind: 'hook.paused', ref: 'whk_1' });
    await later();
    await send({ reach: async () => undefined });
    await later('1 day');
    await send();
    expect(box).toEqual([]);
  });
  it('is tried again for a day when it cannot be sent, at least once an hour', async () => {
    await member('owner');
    await say({ kind: 'source.failed', ref: SOURCE });
    let tries = 0;
    const away = () =>
      send({
        send: async () => {
          tries++;
          throw new Error('No mail server');
        },
      });
    await later();
    await expect(away()).rejects.toThrow('No mail server');
    // Not at once
    await away();
    expect(tries).toBe(1);
    for (let i = 0; i < 40; i++) {
      await later('30 minutes');
      await away().catch(() => {});
    }
    expect(tries).toBeGreaterThan(20);
    await later('5 hours');
    await send();
    expect(box).toEqual([]);
  });
  it('is sent to everybody else when the mail server does not take one address', async () => {
    const [gone] = [await member('owner')];
    await say({ kind: 'source.failed', ref: SOURCE });
    await later();
    await member('owner');
    await say({ kind: 'source.failed', ref: SOURCE });
    await later();
    const some = send({
      send: async (mail) => {
        const refused = { code: 'EENVELOPE', command: 'RCPT TO' };
        if (mail.to.startsWith(gone.actor.id)) throw Object.assign(new Error('No such mailbox'), refused);
        box.push(mail);
      },
    });
    await expect(some).rejects.toThrow('No such mailbox');
    expect(box).toHaveLength(1);
  });
  /** Three people who wait for one each, in this order, and a server that says nothing for some of them. */
  const three = async () => {
    const people: string[] = [];
    for (let i = 0; i < 3; i++) {
      people.push((await member('owner')).actor.id);
      // Whoever was told of it before is not told again
      await say({ kind: 'source.failed', ref: SOURCE });
      await later();
    }
    const asked: string[] = [];
    const silentFor = (silent: string[]) =>
      send({
        send: async (mail) => {
          const id = mail.to.split('@')[0] ?? '';
          asked.push(id);
          if (silent.includes(id)) throw Object.assign(new Error('No answer'), { code: 'ETIMEDOUT', command: 'CONN' });
          box.push(mail);
        },
      });
    return { people, asked, silentFor };
  };
  it('is sent to everybody else when the connection ends at one of them', async () => {
    const { people, asked, silentFor } = await three();
    await expect(silentFor(people.slice(0, 1))).rejects.toThrow('No answer');
    expect(asked.toSorted()).toEqual(people.toSorted());
    expect(box).toHaveLength(2);
  });
  it('is tried for two and no more when the mail server is away', async () => {
    const { people, asked, silentFor } = await three();
    await expect(silentFor(people)).rejects.toThrow('No answer');
    expect(asked).toHaveLength(2);
    expect(box).toEqual([]);
  });
  it('is not tried again at an address that is refused for good, and is at one refused for now', async () => {
    await member('owner');
    await say({ kind: 'source.failed', ref: SOURCE });
    await later();
    let tries = 0;
    const refusing = (responseCode: number) =>
      send({
        send: async () => {
          tries += 1;
          throw Object.assign(new Error('Refused'), { code: 'EENVELOPE', command: 'RCPT TO', responseCode });
        },
      });
    await expect(refusing(450)).rejects.toThrow('Refused');
    await later('2 hours');
    // Whoever runs this need not hear of it. The page Team says so
    await refusing(550);
    await later('2 hours');
    await refusing(550);
    expect(tries).toBe(2);
  });
  it('is not sent about old news', async () => {
    await member('owner');
    await say({ kind: 'source.failed', ref: SOURCE });
    await later('25 hours');
    await send();
    expect(box).toEqual([]);
  });
  it('is sent once by two workers at the same moment', async () => {
    await member('owner');
    await say({ kind: 'source.failed', ref: SOURCE });
    await later();
    await Promise.all([send(), send(), send()]);
    expect(box).toHaveLength(1);
  });
});

it('writes nothing in an email that depends on what somebody typed', () => {
  // The words of an email are fixed. Only the link differs, and it holds IDs and numbers
  for (const kind of Object.keys(NOTICES) as NoticeKind[]) {
    expect(NOTICES[kind].email.every((words) => typeof words === 'string')).toBe(true);
    expect(NOTICES[kind].page('ref_1', '7')).toMatch(/^[a-z]+(\/(ref_1|7)|\?tab=[a-z]+)?$/);
  }
});

describe('what somebody chose', () => {
  it('is offered for what their role can be told about', async () => {
    const owner = await member('owner');
    const groups = async (role: Role) => (await notifications.choices(owner, role)).emails.map((e) => e.group);
    const building = ['sources', 'names', 'versions', 'scores'];
    expect(await groups('owner')).toEqual([...building, 'webhooks', 'jev', 'privacy', 'reports', 'digest']);
    expect(await groups('analyst')).toEqual([...building, 'reports', 'digest']);
    expect(await groups('viewer')).toEqual(['reports', 'digest']);
  });
  it('is theirs alone, and in the trail once', async () => {
    const [{ workspaceId: _, ...me }, other] = [await member('owner'), await member('owner')];
    await notifications.choose(me, { group: 'names', on: false });
    await notifications.choose(me, { group: 'names', on: false });
    const off = async (who: Tenant) =>
      (await notifications.choices(who, 'owner')).emails.filter((e) => !e.on).map((e) => e.group);
    expect([await off(me), await off(other)]).toEqual([['names'], []]);
    await notifications.choose(me, { group: 'names', on: true });
    expect(await off(me)).toEqual([]);
    const texts = (await t.db.withTenant(me, (tx) => trail(tx))).map((e) => e.text);
    expect(texts.filter((x) => x.startsWith('Own emails'))).toEqual([
      'Own emails switched on: New spellings of names wait for approval',
      'Own emails switched off: New spellings of names wait for approval',
    ]);
  });
});

it('forgets after 90 days, and with whoever leaves', async () => {
  const [stays, leaves] = [await member('owner'), await member('admin')];
  await say({ kind: 'source.failed', ref: SOURCE });
  const count = () => t.asAdmin(async (admin) => (await admin`select 1 from churngrid.notifications`).length);
  await t.asAdmin((admin) => admin`delete from churngrid.memberships where user_id = ${leaves.actor.id}`);
  expect(await count()).toBe(1);
  await later('89 days');
  await tidy(t.db);
  expect((await seen(stays)).unread).toBe(1);
  await later('2 days');
  await tidy(t.db);
  expect(await count()).toBe(0);
});
