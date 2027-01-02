import type { Role } from '@churngrid/contract';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Place, Session } from '../src/index.ts';
import { start } from './start.ts';

const PASSWORD = 'otter candle bridge 42';
let on: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  on = await start();
});
afterAll(() => on?.t.stop());
beforeEach(() => on.pass(61));

const enter = async (session: Session, orgId: string): Promise<Place> => {
  const place = await on.auth.organisations.enter(session, orgId, on.from());
  if (!place) throw new Error('Not in this organisation');
  return place;
};
const owner = async () => {
  const who = await on.ready();
  return { ...who, place: await enter(who.session, who.orgId) };
};
const linkTo = async (email: string) =>
  (await on.post()).findLast((m) => m.to === email)?.text.match(/invite#(\S+)/)?.[1] ?? '';
let n = 0;
const ask = async (place: Place, role: Role = 'analyst', email = `invited${++n}@harbour.example`) => {
  await on.auth.organisations.invite(place, { name: 'Robin Hale', email, role });
  return { email, link: await linkTo(email) };
};
/** Somebody invited, joined and signed in with both steps. */
const joined = async (place: Place, role: Role = 'analyst') => {
  const { email, link } = await ask(place, role);
  await on.auth.organisations.accept(link, { name: 'Robin Hale', password: PASSWORD }, on.from());
  const { session } = await on.signIn(email);
  const { key } = await on.auth.second.begin(session, on.from());
  const done = await on.auth.second.confirm(session, on.code(key), on.from());
  return { email, id: done.session.user.id, ...done, place: await enter(done.session, place.tenant.orgId) };
};

describe('an invitation', () => {
  it('goes to no address with a sign that nobody sees', async () => {
    const { place } = await owner();
    const form = { name: 'Robin Hale', email: 'rob\u2060in@harbour.example', role: 'viewer' as const };
    expect(await on.fault(on.auth.organisations.invite(place, form))).toMatchObject({
      faults: [{ field: 'email', message: 'Enter a full email address.' }],
    });
  });
  it('makes an account and a member, once, and says nothing that was typed', async () => {
    const { place, orgId } = await owner();
    const { email, link } = await ask(place, 'manager');
    expect(await on.auth.organisations.look(link)).toEqual({
      email,
      name: 'Robin Hale',
      role: 'manager',
      organisation: 'Harbour IT Support',
      hasAccount: false,
      company: null,
    });
    expect(
      (await on.fault(on.auth.organisations.accept(link, { name: '', password: 'short' }, on.from()))).faults.map(
        (f) => f.field,
      ),
    ).toEqual(['name', 'password']);
    await on.auth.organisations.accept(link, { name: 'Robin Hale', password: PASSWORD }, on.from());
    expect((await on.fault(on.auth.organisations.look(link))).kind).toBe('link');
    const { members, invitations } = await on.auth.organisations.team(place);
    expect(members).toMatchObject([
      { name: 'Marta Ellis', role: 'owner', twoStep: true },
      { name: 'Robin Hale', email, role: 'manager', twoStep: false, seenAt: null },
    ]);
    expect(invitations).toEqual([]);
    expect(await on.trail(orgId)).toEqual(
      expect.arrayContaining([
        'member.invited: Invited someone as Account manager',
        'member.changed: Accepted an invitation as Account manager',
      ]),
    );
  });
  it('puts neither names nor the organisation in the email', async () => {
    const { place } = await owner();
    await on.auth.organisations.invite(place, {
      name: 'Call 0900 now',
      email: 'typed@harbour.example',
      role: 'viewer',
    });
    const [mail] = await on.post();
    for (const typed of ['0900', 'Harbour', 'Marta']) expect(mail?.text + (mail?.subject ?? '')).not.toContain(typed);
  });
  it('lets somebody with an account join with it, and see both organisations', async () => {
    const [a, b] = [await owner(), await owner()];
    const { link } = await ask(a.place, 'viewer', b.email);
    expect((await on.auth.organisations.look(link)).hasAccount).toBe(true);
    await on.auth.organisations.accept(link, undefined, on.from());
    expect(await on.auth.organisations.list(b.session, on.from())).toHaveLength(2);
    // Their own organisation has not opened to the other
    expect(await on.auth.organisations.enter(a.session, b.orgId, on.from())).toBeUndefined();
  });
  it('lasts 7 days, and sending it again makes the old link useless', async () => {
    const { place } = await owner();
    const { email, link } = await ask(place);
    on.pass(7 * 24 * 60 + 1);
    expect((await on.fault(on.auth.organisations.look(link))).kind).toBe('link');
    const [row] = (await on.auth.organisations.team(place)).invitations;
    expect(row?.expired).toBe(true);
    await on.auth.organisations.inviteAgain(place, row?.id ?? '');
    const second = await linkTo(email);
    await on.auth.organisations.inviteAgain(place, row?.id ?? '');
    const third = await linkTo(email);
    expect((await on.fault(on.auth.organisations.look(second))).kind).toBe('link');
    await on.auth.organisations.look(third);
    await on.auth.organisations.withdraw(place, row?.id ?? '');
    expect((await on.fault(on.auth.organisations.look(third))).kind).toBe('link');
  });
  it('cannot be used to send a lot of email, not even by withdrawing each one', async () => {
    const { place } = await owner();
    const form = { name: 'Robin Hale', email: 'again@harbour.example', role: 'viewer' as const };
    for (let i = 0; i < 100; i++) {
      await on.auth.organisations.invite(place, form);
      const [row] = (await on.auth.organisations.team(place)).invitations;
      await on.auth.organisations.withdraw(place, row?.id ?? '');
    }
    expect((await on.fault(on.auth.organisations.invite(place, form))).message).toContain('At most 100');
  });
  it('is refused for somebody already in or already asked', async () => {
    const { place, email } = await owner();
    expect((await on.fault(ask(place, 'viewer', email))).faults[0]?.message).toContain('already in the team');
    const asked = await ask(place);
    expect((await on.fault(ask(place, 'viewer', asked.email))).faults[0]?.message).toContain('already invited');
  });
  it('accepted twice at the same moment makes one member', async () => {
    const { place } = await owner();
    const { link } = await ask(place);
    const form = { name: 'Robin Hale', password: PASSWORD };
    const tries = await Promise.allSettled([1, 2, 3].map(() => on.auth.organisations.accept(link, form, on.from())));
    expect(tries.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await on.auth.organisations.team(place)).members).toHaveLength(2);
  });
});

describe('the last Owner', () => {
  it('cannot leave, be removed or be given another role', async () => {
    const { place, session } = await owner();
    for (const work of [
      () => on.auth.organisations.leave(place),
      () => on.auth.organisations.remove(place, session.user.id),
      () => on.auth.organisations.setRole(place, session.user.id, 'admin'),
    ])
      expect((await on.fault(work())).message).toContain('at least one Owner');
    expect(await enter(session, place.tenant.orgId)).toMatchObject({ role: 'owner' });
  });
  it('is still there when two Owners step down at the same moment', async () => {
    const { place, orgId } = await owner();
    const other = await joined(place, 'owner');
    const fresh = await enter(place.session, orgId);
    const done = await Promise.allSettled([
      on.auth.organisations.leave(fresh),
      on.auth.organisations.leave(other.place),
    ]);
    expect(done.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const left = await on.t.asAdmin((a) => a`select role from churngrid.memberships where org_id = ${orgId}`);
    expect(left).toMatchObject([{ role: 'owner' }]);
  });
  it('is still there when the second change starts before the first has finished', async () => {
    const { place, orgId, session } = await owner();
    const other = await joined(place, 'owner');
    const second = await on.t.asAdmin((first) =>
      on.t.asAdmin((next) =>
        first
          .begin(async (tx) => {
            const down = (a: typeof tx | typeof next, id: string) =>
              a`update churngrid.memberships set role = 'admin' where org_id = ${orgId} and user_id = ${id}`;
            await down(tx, session.user.id);
            let finished = false;
            const waiting = down(next, other.id).then(
              () => 'allowed',
              (e: Error) => e.message,
            );
            waiting.finally(() => {
              finished = true;
            });
            await new Promise((r) => setTimeout(r, 500));
            // It has to wait, because only then can it know whether the first Owner is really gone
            expect(finished).toBe(false);
            return { waiting };
          })
          .then((r) => r.waiting),
      ),
    );
    expect(second).toBe('The last owner has to stay');
  });
  it('is kept by the database itself', async () => {
    const { orgId } = await owner();
    const suspend = on.t.asAdmin(
      (a) => a`update churngrid.memberships set status = 'suspended' where org_id = ${orgId}`,
    );
    await expect(suspend).rejects.toThrow('The last owner has to stay');
  });
});

describe('a member', () => {
  it('gets email about a workspace only while they are active in its organisation', async () => {
    const { place } = await owner();
    const other = await owner();
    const who = await joined(place);
    const reached = (from: Place) => on.auth.reach(from.tenant, who.id);
    expect(await reached(place)).toEqual({ email: who.email });
    expect(await reached(other.place)).toBeUndefined();
    const become = (status: string) =>
      on.t.asAdmin((a) => a`update churngrid.memberships set status = ${status} where user_id = ${who.id}`);
    await become('suspended');
    expect(await reached(place)).toBeUndefined();
    const everyone = await on.auth.everyone(place.tenant);
    expect(everyone.map((p) => [p.id === who.id, p.active]).toSorted()).toEqual([
      [false, true],
      [true, false],
    ]);
    await become('active');
    await on.auth.organisations.remove(place, who.id);
    expect(await reached(place)).toBeUndefined();
  });
  it('is signed out everywhere at once when removed, and finds nothing there afterwards', async () => {
    const { place, orgId } = await owner();
    const who = await joined(place);
    expect(await on.auth.session(who.secret, on.from())).toBeDefined();
    await on.auth.organisations.remove(place, who.id);
    expect(await on.auth.session(who.secret, on.from())).toBeUndefined();
    // Even a request that was already under way
    expect(await on.auth.organisations.enter(who.session, orgId, on.from())).toBeUndefined();
    expect(await on.trail(orgId)).toContain('member.removed: Removed someone from the team');
  });
  it('is signed out when their role changes, which needs a new code', async () => {
    const { place, orgId, secret, key } = await owner();
    const who = await joined(place);
    on.pass(11);
    const stale = await enter((await on.auth.session(secret, on.from())) as Session, orgId);
    expect((await on.fault(on.auth.organisations.setRole(stale, who.id, 'viewer'))).kind).toBe('again');
    await on.auth.second.again(stale.session, { kind: 'code', code: on.code(key) }, on.from());
    const fresh = await enter((await on.auth.session(secret, on.from())) as Session, orgId);
    await on.auth.organisations.setRole(fresh, who.id, 'viewer');
    expect(await on.auth.session(who.secret, on.from())).toBeUndefined();
    expect(await on.auth.session(secret, on.from())).toBeDefined();
    expect(await on.trail(orgId)).toContain('member.changed: Changed a role from Analyst to Viewer');
  });
  it('who is an Admin cannot make, change, remove or invite an Owner', async () => {
    const { place, session } = await owner();
    const admin = await joined(place, 'admin');
    const other = await joined(place, 'viewer');
    for (const work of [
      () => ask(admin.place, 'owner'),
      () => on.auth.organisations.setRole(admin.place, admin.id, 'owner'),
      () => on.auth.organisations.setRole(admin.place, session.user.id, 'viewer'),
      () => on.auth.organisations.remove(admin.place, session.user.id),
    ])
      expect((await on.fault(work())).message).toContain('Only an Owner');
    await on.auth.organisations.setRole(admin.place, other.id, 'manager');
  });
  it('of another organisation cannot be reached', async () => {
    const [a, b] = [await owner(), await owner()];
    for (const work of [
      () => on.auth.organisations.remove(a.place, b.session.user.id),
      () => on.auth.organisations.setRole(a.place, b.session.user.id, 'viewer'),
    ])
      expect((await on.fault(work())).message).toContain('not in the team');
    const asked = await ask(b.place);
    const [row] = (await on.auth.organisations.team(b.place)).invitations;
    expect((await on.fault(on.auth.organisations.withdraw(a.place, row?.id ?? ''))).kind).toBe('refused');
    await on.auth.organisations.look(asked.link);
  });
});

describe('a workspace', () => {
  it('has a name of its own in its organisation, whatever the capitals', async () => {
    const [a, b] = [await owner(), await owner()];
    await on.auth.organisations.addWorkspace(a.place, { name: 'UK clients', about: 'Support contracts' });
    expect(
      (await on.fault(on.auth.organisations.addWorkspace(a.place, { name: ' uk CLIENTS ', about: '' }))).faults,
    ).toEqual([{ field: 'name', message: 'This organisation already has a workspace with that name.' }]);
    expect(
      (await on.fault(on.auth.organisations.addWorkspace(a.place, { name: ' ', about: '' }))).faults[0]?.message,
    ).toBe('Enter a name.');
    await on.auth.organisations.addWorkspace(b.place, { name: 'UK clients', about: '' });
    const seen = await on.auth.organisations.list(a.session, on.from());
    expect(seen).toMatchObject([
      { id: a.orgId, role: 'owner', workspaces: [{ name: 'UK clients', about: 'Support contracts' }] },
    ]);
    expect(await on.trail(a.orgId)).toContain('workspace.created: Workspace created');
  });
});

describe('after ChurnGrid went back to a backup', () => {
  it('nobody gets in or joins, and nobody changes anything, until it knows who was shut out since', async () => {
    const { place, session, orgId } = await owner();
    const who = await joined(place);
    const { email, link } = await ask(place);
    const accept = () => on.auth.organisations.accept(link, { name: 'Robin Hale', password: PASSWORD }, on.from());
    await on.t.asAdmin((a) => a`update churngrid.notes_kept set line = null`);
    try {
      for (const work of [
        () => on.auth.organisations.enter(who.session, orgId, on.from()),
        () => on.auth.organisations.enter(session, orgId, on.from()),
        () => on.auth.organisations.look(link),
        accept,
        () => on.auth.closing.stillOpen(place),
      ])
        expect((await on.fault(work())).message).toContain('went back to an earlier backup');
      // For what has nobody's data in it
      expect(await on.auth.organisations.enter(session, orgId, on.from(), true)).toBeDefined();
      expect(await on.auth.organisations.list(session, on.from())).toMatchObject([{ held: true, workspaces: [] }]);
    } finally {
      await on.t.asAdmin((a) => a`update churngrid.notes_kept set line = churngrid.line_now()`);
    }
    await on.auth.closing.stillOpen(await enter(who.session, orgId));
    await accept();
    expect((await on.auth.organisations.team(place)).members.map((m) => m.email)).toContain(email);
  });
});
