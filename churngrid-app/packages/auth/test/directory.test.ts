import { SoftKey } from '@churngrid/testing';
import { describe, expect, it, vi } from 'vitest';
import { type Caller, type FoundUser, ScimFault } from '../src/index.ts';
import { GROUP, PATCH, USER } from '../src/scim.ts';
import { enter, joined, next, on, organisation, ready, records, signedIn, signIn, signOn } from './company.ts';

const directory = () => on.auth.directory;
const FROM = { address: '203.0.113.20' };
const ALL = { start: 1, count: 100 };
const fault = (work: Promise<unknown>) =>
  work.then(
    () => 'none',
    (e) => {
      if (!(e instanceof ScimFault)) throw e;
      return e.scimType ? `${e.status} ${e.scimType}` : String(e.status);
    },
  );
/** An organisation whose directory has a token. */
const withDirectory = async (make: () => ReturnType<typeof organisation> = organisation) => {
  const org = await make();
  const { token } = await directory().addToken(org.place);
  const tenant = await directory().enter(token, FROM);
  if (!tenant) throw new Error('The token did not work');
  return { ...org, token, tenant };
};
type Org = Awaited<ReturnType<typeof withDirectory>>;
const person = (org: Org, more: object = {}) => ({
  schemas: [USER],
  userName: `person${next()}@${org.domain}`,
  displayName: 'Robin Hale',
  ...more,
});
const add = (org: Org, more: object = {}) => directory().users.add(org.tenant, person(org, more));
const patch = (...Operations: object[]) => ({ schemas: [PATCH], Operations });
const active = (value: boolean) => patch({ op: 'replace', path: 'active', value });
const addGroup = (org: Org, people: { id: string }[] = [], more: object = {}) =>
  directory().groups.add(org.tenant, {
    schemas: [GROUP],
    displayName: `Group ${next()}`,
    members: people.map((p) => ({ value: p.id })),
    ...more,
  });
const roleOf = async (org: Org, id: string) =>
  (await on.auth.organisations.team(org.place)).members.find((m) => m.id === id);
const entries = async (org: Org) =>
  (await on.auth.trail.read(org.place, {})).entries.map((e) => `${e.who}: ${e.text}${e.about ? ` (${e.about})` : ''}`);

describe('a directory token', () => {
  it('is shown once, kept as a fingerprint, and at most two at a time', async () => {
    const { place, token, tenant, orgId } = await withDirectory();
    expect(token).toMatch(/^scim_[\w-]{43}$/);
    expect(tenant).toMatchObject({ orgId, actor: { id: 'directory', route: 'SCIM', address: '203.0.113.20' } });
    const rows = JSON.stringify(await on.t.asAdmin((sql) => sql`select * from churngrid.scim_tokens`));
    expect(rows).not.toContain(token);
    const second = await directory().addToken(place);
    expect((await on.fault(directory().addToken(place))).message).toContain('two tokens already');
    const { tokens } = await directory().read(place);
    expect(tokens.map((t) => Boolean(t.usedAt))).toEqual([true, false]);
    await directory().removeToken(place, tokens[0]?.id ?? '');
    expect(await directory().enter(token, FROM)).toBeUndefined();
    expect(await directory().enter(second.token, FROM)).toBeDefined();
    expect(await directory().enter(`scim_${'x'.repeat(43)}`, FROM)).toBeUndefined();
    const trail = (await on.trail(orgId)).join();
    expect(trail).toContain('Made the directory token scim_');
    expect(trail).toContain('Removed the directory token scim_');
    expect(trail).not.toContain(token);
  });
  it('is made only by somebody who has just shown who they are, and never three at once', async () => {
    const { place } = await organisation();
    const old = { ...place, session: { ...place.session, provedAt: null } };
    expect((await on.fault(directory().addToken(old))).kind).toBe('again');
    const made = await Promise.allSettled([1, 2, 3, 4].map(() => directory().addToken(place)));
    expect(made.filter((m) => m.status === 'fulfilled')).toHaveLength(2);
  });
});

describe('a directory', () => {
  it('adds somebody with the first role, who then signs on as that person', async () => {
    const org = await withDirectory(ready);
    const made = await add(org, { externalId: 'e1', name: { givenName: 'Robin', familyName: 'Hale' } });
    expect(made).toMatchObject({ active: true, externalId: 'e1', name: 'Robin Hale', groups: [] });
    expect(await roleOf(org, made.id)).toMatchObject({ role: 'viewer', status: 'active' });
    expect((await signedIn(org, made.userName)).session.user.id).toBe(made.id);
    expect(await entries(org)).toContain('Directory: Added someone as Viewer (Robin Hale)');
  });
  it('finds people by address and by its own ID, and page by page', async () => {
    const org = await withDirectory();
    const made: FoundUser[] = [];
    for (const externalId of ['a', 'b', 'c']) made.push(await add(org, { externalId }));
    const find = async (filter: string) => (await directory().users.list(org.tenant, { ...ALL, filter })).found;
    const [first] = made;
    expect(await find(`userName eq "${first?.userName.toUpperCase()}"`)).toEqual([first]);
    expect(await find('externalId eq "b"')).toMatchObject([{ id: made[1]?.id }]);
    expect(await find(`externalId eq "b" and userName eq "${first?.userName}"`)).toEqual([]);
    expect(await find('externalId eq "B"')).toEqual([]);
    const pages = await Promise.all([1, 2, 3].map((start) => directory().users.list(org.tenant, { start, count: 1 })));
    expect(new Set(pages.flatMap((p) => p.found.map((u) => u.id)))).toEqual(new Set(made.map((u) => u.id)));
    expect(pages[0]?.total).toBe(3);
    expect(await directory().users.list(org.tenant, { start: 1, count: 0 })).toEqual({ total: 3, found: [] });
    expect((await directory().users.list(org.tenant, { start: 9, count: 5 })).found).toEqual([]);
  });
  it('sees nobody outside the proved domains', async () => {
    // The Owner has an address in another domain
    const org = await withDirectory();
    expect((await directory().users.list(org.tenant, ALL)).total).toBe(0);
    expect(await fault(directory().users.one(org.tenant, org.owner))).toBe('404');
    expect(await fault(directory().users.patch(org.tenant, org.owner, active(false)))).toBe('404');
    expect(await fault(directory().users.remove(org.tenant, org.owner))).toBe('404');
    expect(await fault(addGroup(org, [{ id: org.owner }]))).toBe('400 invalidValue');
    for (const userName of ['robin@elsewhere.example', 'robin', `\uff52obin@${org.domain}`, `@${org.domain}`])
      expect(await fault(add(org, { userName })), userName).toBe('400 invalidValue');
  });
  it('suspends somebody, whose sessions end in the same moment, and lets them in again', async () => {
    const org = await withDirectory(ready);
    const made = await add(org);
    const one = await signedIn(org, made.userName);
    await directory().users.patch(org.tenant, made.id, active(false));
    expect(await on.auth.session(one.secret, on.from())).toBeUndefined();
    expect(await signIn(org, made.userName)).toMatchObject({ fault: 'suspended' });
    expect(await roleOf(org, made.id)).toMatchObject({ status: 'suspended' });
    // Saying it twice is one event
    const { changedAt } = await directory().users.patch(org.tenant, made.id, active(false));
    expect((await directory().users.one(org.tenant, made.id)).changedAt).toEqual(changedAt);
    // Everything again without a word about it does not let them in
    await directory().users.replace(org.tenant, made.id, { schemas: [USER], userName: made.userName });
    expect((await directory().users.one(org.tenant, made.id)).active).toBe(false);
    await directory().users.patch(org.tenant, made.id, active(true));
    expect((await signedIn(org, made.userName)).session.user.id).toBe(made.id);
    const said = await entries(org);
    expect(said.filter((e) => e.includes('Suspended someone'))).toHaveLength(1);
    expect(said).toContain('Directory: Let someone in again (Robin Hale)');
  });
  it('removes somebody, and can add them again', async () => {
    const org = await withDirectory(ready);
    const made = await add(org);
    const one = await signedIn(org, made.userName);
    await directory().users.remove(org.tenant, made.id);
    expect(await on.auth.session(one.secret, on.from())).toBeUndefined();
    expect(await fault(directory().users.one(org.tenant, made.id))).toBe('404');
    expect(await fault(directory().users.remove(org.tenant, made.id))).toBe('404');
    expect((await add(org, { userName: made.userName })).id).toBe(made.id);
  });
  it('leaves no way in for whoever had an address that is given out again', async () => {
    const [org, other] = [await withDirectory(), await withDirectory()];
    const again = async (email: string) => {
      const { id } = (await on.signIn(email)).session.user;
      await directory().users.remove(org.tenant, id);
      expect((await add(org, { userName: email })).id).toBe(id);
      return on.signIn(email).then(
        () => 'in',
        () => 'refused',
      );
    };
    const gone = `gone${next()}@${org.domain}`;
    await joined(org.place, gone, 'viewer');
    expect(await again(gone)).toBe('refused');
    // What opens another organisation too is not for this directory to end
    const both = `both${next()}@${org.domain}`;
    await joined(other.place, both, 'viewer');
    await add(org, { userName: both });
    expect(await again(both)).toBe('in');
  });
  it('gives nobody an address with a sign that nobody sees', async () => {
    const org = await withDirectory();
    const userName = `rob\u00adin${next()}@${org.domain}`;
    expect(await fault(add(org, { userName }))).toBe('400 invalidValue');
    const made = await add(org);
    const change = patch({ op: 'replace', path: 'userName', value: userName });
    expect(await fault(directory().users.patch(org.tenant, made.id, change))).toBe('400 invalidValue');
  });
  it('finds somebody who was there before it, and does not add them twice', async () => {
    const org = await withDirectory();
    const email = `early${next()}@${org.domain}`;
    const { session } = await joined(org.place, email, 'manager');
    expect(await fault(add(org, { userName: email }))).toBe('409 uniqueness');
    const { found } = await directory().users.list(org.tenant, { ...ALL, filter: `userName eq "${email}"` });
    expect(found).toMatchObject([{ id: session.user.id, active: true }]);
    await directory().users.patch(org.tenant, session.user.id, patch({ op: 'add', path: 'externalId', value: 'e9' }));
    expect(await roleOf(org, session.user.id)).toMatchObject({ role: 'manager' });
  });
  it('settles a waiting invitation, but not one for a role that it cannot give', async () => {
    const org = await withDirectory();
    const ask = async (role: 'analyst' | 'admin') => {
      const email = `asked${next()}@${org.domain}`;
      await on.auth.organisations.invite(org.place, { name: 'Dana Reed', email, role });
      return directory().users.add(org.tenant, { schemas: [USER], userName: email });
    };
    const [analyst, admin] = [await ask('analyst'), await ask('admin')];
    expect(analyst.name).toBe('Dana Reed');
    expect(await roleOf(org, analyst.id)).toMatchObject({ role: 'analyst' });
    expect(await roleOf(org, admin.id)).toMatchObject({ role: 'viewer' });
    expect((await on.auth.organisations.team(org.place)).invitations).toEqual([]);
    expect((await entries(org)).join()).toContain('Their invitation as Admin no longer counts');
  });
  it('changes a name and an address, and signs them out', async () => {
    const org = await withDirectory(ready);
    const made = await add(org);
    const one = await signedIn(org, made.userName);
    const userName = `new${next()}@${org.domain}`;
    const changed = await directory().users.patch(
      org.tenant,
      made.id,
      patch({ op: 'replace', value: { userName, displayName: 'Robin Hales' } }),
    );
    expect(changed).toMatchObject({ id: made.id, userName, name: 'Robin Hales' });
    expect(await on.auth.session(one.secret, on.from())).toBeUndefined();
    expect((await signedIn(org, userName)).session.user).toMatchObject({ id: made.id, name: 'Robin Hales' });
    const other = await add(org);
    const take = patch({ op: 'replace', path: 'userName', value: other.userName });
    expect(await fault(directory().users.patch(org.tenant, made.id, take))).toBe('409 uniqueness');
    const away = patch({ op: 'replace', path: 'userName', value: 'robin@elsewhere.example' });
    expect(await fault(directory().users.patch(org.tenant, made.id, away))).toBe('400 invalidValue');
  });
  it('adds a part of a name to the name that it reads', async () => {
    const org = await withDirectory();
    const { session } = await joined(org.place, `early${next()}@${org.domain}`, 'viewer');
    const part = patch({ op: 'replace', path: 'name.familyName', value: 'Hales' });
    expect(await directory().users.patch(org.tenant, session.user.id, part)).toMatchObject({
      name: 'Robin Hale',
      names: { displayName: 'Robin Hale', familyName: 'Hales' },
    });
    expect(await roleOf(org, session.user.id)).toMatchObject({ name: 'Robin Hale' });
    await directory().users.patch(org.tenant, session.user.id, patch({ op: 'add', path: 'externalId', value: 'e7' }));
    expect(await entries(org)).toContain('Directory: Linked someone to their entry in the directory (Robin Hale)');
  });
});

describe('a group', () => {
  it('gives its people a role at once, the strongest of several, and takes it back', async () => {
    const org = await withDirectory();
    const [a, b] = [await add(org), await add(org)];
    const [team, leads] = [await addGroup(org, [a, b]), await addGroup(org, [a])];
    expect((await directory().users.one(org.tenant, a.id)).groups.map((g) => g.id)).toEqual([team.id, leads.id]);
    await directory().setGroupRole(org.place, team.id, 'manager');
    await directory().setGroupRole(org.place, leads.id, 'admin');
    expect([(await roleOf(org, a.id))?.role, (await roleOf(org, b.id))?.role]).toEqual(['admin', 'manager']);
    const leave = patch({ op: 'remove', path: `members[value eq "${a.id}"]` });
    await directory().groups.patch(org.tenant, leads.id, leave);
    expect((await roleOf(org, a.id))?.role).toBe('manager');
    await directory().groups.remove(org.tenant, team.id);
    expect((await roleOf(org, a.id))?.role).toBe('viewer');
    const said = (await entries(org)).join('\n');
    expect(said).toContain('Directory: Changed a role from Admin to Account manager, by their groups (Robin Hale)');
    expect(said).toContain('Marta Ellis: Changed a role from Account manager to Admin, by their groups (Robin Hale)');
    expect(said).toContain('Directory: Removed a group, which gave the role Account manager');
  });
  it('without a role changes nobody', async () => {
    const org = await withDirectory();
    const { session } = await joined(org.place, `early${next()}@${org.domain}`, 'analyst');
    const group = await addGroup(org, [session.user]);
    await directory().groups.remove(org.tenant, group.id);
    expect((await roleOf(org, session.user.id))?.role).toBe('analyst');
  });
  it('decides the role as long as there is a directory', async () => {
    const org = await withDirectory();
    const made = await add(org);
    const group = await addGroup(org, [made]);
    await directory().setGroupRole(org.place, group.id, 'analyst');
    expect(await roleOf(org, made.id)).toMatchObject({ byGroup: true });
    const change = (role: 'viewer' | 'owner') => on.auth.organisations.setRole(org.place, made.id, role);
    expect((await on.fault(change('viewer'))).message).toContain('directory');
    // Made an Owner by an Owner, and out of its reach. As soon as they are not, the group counts again
    await change('owner');
    await directory().groups.patch(org.tenant, group.id, patch({ op: 'remove', path: 'members' }));
    expect(await roleOf(org, made.id)).toMatchObject({ role: 'owner', byGroup: false });
    await directory().groups.patch(
      org.tenant,
      group.id,
      patch({ op: 'add', path: 'members', value: [{ value: made.id }] }),
    );
    await change('viewer');
    expect(await roleOf(org, made.id)).toMatchObject({ role: 'analyst' });
    for (const { id } of (await directory().read(org.place)).tokens) await directory().removeToken(org.place, id);
    await change('viewer');
    expect(await roleOf(org, made.id)).toMatchObject({ role: 'viewer', byGroup: false });
  });
  it('counts again after a time without a token or a proved domain', async () => {
    const org = await withDirectory();
    const made = await add(org);
    const group = await addGroup(org, [made]);
    await directory().setGroupRole(org.place, group.id, 'analyst');
    const change = () => on.auth.organisations.setRole(org.place, made.id, 'manager');
    for (const { id } of (await directory().read(org.place)).tokens) await directory().removeToken(org.place, id);
    await change();
    const { token } = await directory().addToken(org.place);
    expect(await roleOf(org, made.id)).toMatchObject({ role: 'analyst', byGroup: true });
    const tenant = await directory().enter(token, FROM);
    if (!tenant) throw new Error('The token did not work');

    await signOn().removeDomain(org.place, org.domain);
    expect((await directory().groups.one(tenant, group.id)).people).toEqual([]);
    // What it cannot see it cannot take away either
    await directory().groups.patch(tenant, group.id, patch({ op: 'remove', path: 'members' }));
    expect(await roleOf(org, made.id)).toMatchObject({ role: 'analyst', byGroup: false });
    await change();
    await signOn().addDomain(org.place, org.domain);
    const [added] = (await signOn().read(org.place)).domains;
    records[`_churngrid.${org.domain}`] = [added?.record ?? ''];
    await signOn().checkDomain(org.place, org.domain);
    expect(await roleOf(org, made.id)).toMatchObject({ role: 'analyst', byGroup: true });
  });
  it('counts for somebody who stops being an Owner in the same moment', async () => {
    const org = await withDirectory();
    const made = await add(org);
    const group = await addGroup(org);
    await directory().setGroupRole(org.place, group.id, 'analyst');
    const people = (op: string) => patch({ op, path: 'members', value: [{ value: made.id }] });
    for (let i = 0; i < 6; i++) {
      await on.auth.organisations.setRole(org.place, made.id, 'owner');
      await directory().groups.patch(org.tenant, group.id, people('remove'));
      await Promise.all([
        on.auth.organisations.setRole(org.place, made.id, 'viewer'),
        directory().groups.patch(org.tenant, group.id, people('add')),
      ]);
      expect(await roleOf(org, made.id)).toMatchObject({ role: 'analyst', byGroup: true });
    }
  });
  it('is found, renamed and changed, with one name each', async () => {
    const org = await withDirectory();
    const [a, b] = [await add(org), await add(org)];
    const group = await addGroup(org, [a], { displayName: 'Data team', externalId: 'g1' });
    expect(group).toMatchObject({ displayName: 'Data team', externalId: 'g1', people: [{ id: a.id }] });
    expect(await fault(addGroup(org, [], { displayName: 'data TEAM' }))).toBe('409 uniqueness');
    const find = async (filter: string) => (await directory().groups.list(org.tenant, { ...ALL, filter })).total;
    expect(await find('displayName eq "DATA team"')).toBe(1);
    expect(await find('externalId eq "g1"')).toBe(1);
    expect(await find(`id eq "${group.id}" and members eq "${a.id}"`)).toBe(1);
    expect(await find(`id eq "${group.id}" and members[value eq "${b.id}"]`)).toBe(0);
    const body = { schemas: [GROUP], displayName: 'Data', members: [{ value: b.id }] };
    const changed = await directory().groups.replace(org.tenant, group.id, body);
    expect(changed).toMatchObject({ displayName: 'Data', people: [{ id: b.id }] });
    expect(changed.externalId).toBeUndefined();
    expect(await fault(directory().groups.one(org.tenant, 'scg_x'))).toBe('404');
  });
});

describe('whoever has a token', () => {
  it('can do no more once it is removed, not even what has begun', async () => {
    const org = await withDirectory();
    const [token] = (await directory().read(org.place)).tokens;
    await directory().removeToken(org.place, token?.id ?? '');
    expect(await fault(add(org))).toBe('401');
  });
  it('leaves nothing that opened an account to whoever had it before', async () => {
    const org = await withDirectory();
    const before = `before${next()}@${org.domain}`;
    const after = `after${next()}@${org.domain}`;
    const { session, secret } = await joined(org.place, before, 'viewer');
    const { id } = session.user;
    await on.auth.forgot({ email: before }, on.from());
    await directory().users.patch(org.tenant, id, patch({ op: 'replace', path: 'userName', value: after }));
    expect(await on.auth.session(secret, on.from())).toBeUndefined();
    for (const email of [before, after]) expect((await on.fault(on.signIn(email))).kind).toBe('refused');
    expect((await on.post()).filter((m) => m.to === before || m.to === after)).toEqual([]);
    for (const table of ['passkeys', 'authenticators', 'recovery_codes', 'trusted_devices', 'links']) {
      const left = await on.t.asAdmin((sql) => sql`select 1 from churngrid.${sql(table)} where user_id = ${id}`);
      expect(left, table).toHaveLength(0);
    }
  });
  it('leaves no passkey that was used or added while the address changed, whenever that was', async () => {
    const org = await withDirectory();
    const { passkeys } = on.auth;
    const real = on.t.db.withoutTenant.bind(on.t.db);
    const run = async (kind: 'use' | 'add', at: number) => {
      const { session, secret } = await joined(org.place, `old${next()}@${org.domain}`, 'viewer');
      const key = new SoftKey('https://churngrid.example');
      const add = async () => {
        const answer = key.register(await passkeys.beginAdd(session, 'Laptop'));
        return () => passkeys.add(session, { name: 'Laptop', answer }, on.from());
      };
      const use = async () => {
        const answer = key.answer(await passkeys.beginSignIn(on.from()));
        return () => passkeys.signIn(answer, on.from());
      };
      if (kind === 'use') await (await add())();
      const work = await (kind === 'use' ? use() : add());
      const move = patch({ op: 'replace', path: 'userName', value: `new${next()}@${org.domain}` });
      let step = 0;
      // Just before the step that is the `at`th to look at people
      const spy = vi.spyOn(on.t.db, 'withoutTenant').mockImplementation(async (w) => {
        if (++step === at) await directory().users.patch(org.tenant, session.user.id, move);
        return real(w);
      });
      const done = await work().catch(() => undefined);
      spy.mockRestore();
      if (step < at) return false;
      if (done) expect(await on.auth.session(done.secret, on.from()), `${kind} ${at}`).toBeUndefined();
      expect(await on.auth.session(secret, on.from())).toBeUndefined();
      await expect((await use())(), `${kind} ${at}`).rejects.toThrow();
      return true;
    };
    for (const kind of ['use', 'add'] as const) {
      let steps = 0;
      while (await run(kind, steps + 1)) steps++;
      expect(steps).toBeGreaterThan(2);
    }
  });
  it('cannot learn who has an account elsewhere', async () => {
    const [org, other] = [await withDirectory(), await withDirectory()];
    const email = `both${next()}@${org.domain}`;
    await joined(other.place, email, 'analyst');
    const { users } = directory();
    const made = await users.add(org.tenant, { schemas: [USER], userName: email });
    expect(made.name).toBe(email.split('@')[0]);
    expect((await addGroup(org, [made])).people).toEqual([{ id: made.id, name: made.name }]);
    // Taken by somebody whom it cannot see, or belonging elsewhere, is the same answer
    const outside = `out${next()}@${org.domain}`;
    await joined(other.place, outside, 'analyst');
    const mover = await add(org);
    const to = (userName: string) => patch({ op: 'replace', path: 'userName', value: userName });
    const said = async (work: Promise<unknown>) => work.then(String, String);
    const free = `free${next()}@${org.domain}`;
    expect(await said(users.patch(org.tenant, mover.id, to(outside)))).toBe(
      await said(users.patch(org.tenant, made.id, to(free))),
    );
  });
  it('signs somebody out of the other organisations only if there are none', async () => {
    const [org, other] = [await withDirectory(ready), await withDirectory()];
    const email = `both${next()}@${org.domain}`;
    const own = await joined(other.place, email, 'analyst');
    const made = await add(org, { userName: email });
    const through = await signedIn(org, email);
    await directory().users.patch(org.tenant, made.id, active(false));
    expect(await on.auth.session(through.secret, on.from())).toBeUndefined();
    expect(await on.auth.session(own.secret, on.from())).toBeDefined();
    expect(await on.auth.organisations.enter(own.session, org.orgId, on.from())).toBeUndefined();
  });
  it('changes the address of somebody who is signing on in the same moment', async () => {
    const org = await withDirectory(ready);
    let { id, userName } = await add(org);
    for (let i = 0; i < 8; i++) {
      const value = `moved${next()}@${org.domain}`;
      const [done] = await Promise.all([
        signIn(org, userName),
        directory().users.patch(org.tenant, id, patch({ op: 'replace', path: 'userName', value })),
      ]);
      // In before it, and signed out by it, or too late to be this person
      if (done.signedIn?.session.user.id === id)
        expect(await on.auth.session(done.signedIn.secret, on.from())).toBeUndefined();
      userName = value;
    }
  });
  it('suspends somebody who is signing on in the same moment', async () => {
    const org = await withDirectory(ready);
    const made = await add(org);
    for (let i = 0; i < 8; i++) {
      await directory().users.patch(org.tenant, made.id, active(true));
      const [done] = await Promise.all([
        signIn(org, made.userName),
        directory().users.patch(org.tenant, made.id, active(false)),
      ]);
      if (done.signedIn) expect(await on.auth.session(done.signedIn.secret, on.from())).toBeUndefined();
    }
  });
  it('can do nothing to an Owner, whichever way it is asked', async () => {
    const org = await withDirectory();
    const email = `boss${next()}@${org.domain}`;
    const { session, secret } = await joined(org.place, email, 'owner');
    const { id } = session.user;
    const group = await addGroup(org, [session.user]);
    await directory().setGroupRole(org.place, group.id, 'viewer');
    const { users } = directory();
    const whole = { schemas: [USER], userName: email };
    for (const work of [
      () => users.patch(org.tenant, id, active(false)),
      () => users.patch(org.tenant, id, active(true)),
      () => users.patch(org.tenant, id, patch({ op: 'replace', path: 'userName', value: `me@${org.domain}` })),
      () => users.patch(org.tenant, id, patch({ op: 'replace', path: 'displayName', value: 'Nobody' })),
      () => users.replace(org.tenant, id, { ...whole, active: false }),
      () => users.remove(org.tenant, id),
    ])
      expect(await fault(work())).toBe('403');
    expect(await fault(users.add(org.tenant, { ...whole, active: false }))).toBe('409 uniqueness');
    expect(await roleOf(org, id)).toMatchObject({ role: 'owner', status: 'active', name: 'Robin Hale', email });
    expect(await on.auth.session(secret, on.from())).toBeDefined();
    expect(await entries(org)).toContain(
      'Directory: Refused: This person is an Owner, whom a directory cannot change. Do it under Team in ChurnGrid, or leave them out of what your directory sends. (Robin Hale)',
    );
  });
  it('cannot make an Owner, nor give a role that nobody gave to a group', async () => {
    const org = await withDirectory();
    const made = await add(org, { roles: [{ value: 'owner', primary: true }], role: 'owner', entitlements: ['admin'] });
    await addGroup(org, [made], { displayName: 'Owner', role: 'owner' });
    await addGroup(org, [made], { displayName: 'Admin' });
    expect((await roleOf(org, made.id))?.role).toBe('viewer');
    // Nor does the database let a group be given it
    const group = await addGroup(org);
    await expect(directory().setGroupRole(org.place, group.id, 'owner' as 'admin')).rejects.toThrow();
  });
  it('cannot become somebody with a role that it could not give', async () => {
    const org = await withDirectory();
    const { session } = await joined(org.place, `chief${next()}@${org.domain}`, 'admin');
    const move = patch({ op: 'replace', path: 'userName', value: `thief${next()}@${org.domain}` });
    expect(await fault(directory().users.patch(org.tenant, session.user.id, move))).toBe('403');
  });
  it('has no say over somebody’s other organisations', async () => {
    const [org, other] = [await withDirectory(), await withDirectory()];
    const email = `both${next()}@${org.domain}`;
    const { session } = await joined(other.place, email, 'analyst');
    const made = await add(org, { userName: email, displayName: 'Changed' });
    expect(made).toMatchObject({ id: session.user.id, name: 'Changed' });
    expect(await roleOf(org, made.id)).toMatchObject({ name: 'Robin Hale' });
    const move = patch({ op: 'replace', path: 'userName', value: `else${next()}@${org.domain}` });
    expect(await fault(directory().users.patch(org.tenant, made.id, move))).toBe('403');
    await directory().users.patch(org.tenant, made.id, active(false));
    await directory().users.remove(org.tenant, made.id);
    expect(await enter(session, other.orgId)).toMatchObject({ role: 'analyst' });
  });
  it('of another organisation finds nothing of this one', async () => {
    const [org, thief] = [await withDirectory(), await withDirectory()];
    const made = await add(org);
    const group = await addGroup(org, [made]);
    const { users, groups } = directory();
    const { tenant } = thief;
    for (const work of [
      () => users.one(tenant, made.id),
      () => users.patch(tenant, made.id, active(false)),
      () => users.replace(tenant, made.id, { schemas: [USER], userName: made.userName }),
      () => users.remove(tenant, made.id),
      () => groups.one(tenant, group.id),
      () => groups.patch(tenant, group.id, patch({ op: 'remove', path: 'members' })),
      () => groups.replace(tenant, group.id, { schemas: [GROUP], displayName: 'Mine' }),
      () => groups.remove(tenant, group.id),
    ])
      expect(await fault(work())).toBe('404');
    expect(await fault(addGroup(thief, [made]))).toBe('400 invalidValue');
    for (const filter of [`userName eq "${made.userName}"`, `id eq "${made.id}"`])
      expect((await users.list(tenant, { ...ALL, filter })).total).toBe(0);
    expect((await on.fault(directory().setGroupRole(thief.place, group.id, 'admin'))).kind).toBe('refused');
    expect((await directory().read(org.place)).groups).toMatchObject([{ role: null, people: 1 }]);
  });
  it('fills the audit trail only so far', async () => {
    const org = await withDirectory();
    const { session } = await joined(org.place, `boss${next()}@${org.domain}`, 'owner');
    const tries = Array.from({ length: 105 }, () => directory().users.remove(org.tenant, session.user.id));
    expect(new Set(await Promise.all(tries.map(fault)))).toEqual(new Set(['403']));
    const [row] = await on.t.asAdmin(
      (sql) => sql`select count(*)::int as n from churngrid.ledger_entries
                   where org_id = ${org.orgId} and text like 'Refused: This person is an Owner%'`,
    );
    expect(row?.n).toBe(100);
  });
});

it('many changes at once wait for one another', async () => {
  const org = await withDirectory(ready);
  const people = await Promise.all([1, 2, 3, 4].map(() => add(org)));
  const group = await addGroup(org, people);
  const [first, second, third] = people as [FoundUser, FoundUser, FoundUser];
  const { users, groups } = directory();
  const member = (op: string, p: FoundUser): [Caller, string, object] => [
    org.tenant,
    group.id,
    patch({ op, path: 'members', value: [{ value: p.id }] }),
  ];
  for (let i = 0; i < 4; i++) {
    const done = await Promise.allSettled([
      directory().setGroupRole(org.place, group.id, i % 2 ? 'analyst' : 'manager'),
      groups.patch(...member('remove', first)),
      groups.patch(...member('add', first)),
      users.patch(org.tenant, second.id, active(i % 2 === 0)),
      users.patch(org.tenant, third.id, patch({ op: 'replace', path: 'displayName', value: `Robin ${i}` })),
      signIn(org, third.userName),
      signIn(org, first.userName),
      on.auth.signOn.set(org.place, { firstRole: i % 2 ? 'viewer' : 'manager' }),
      add(org),
      on.auth.organisations.setRole(org.place, third.id, 'owner').catch(() => {}),
    ]);
    // Somebody may be an Owner at that moment, which is an answer and not a fault
    expect(done.filter((d) => d.status === 'rejected' && !(d.reason instanceof ScimFault))).toEqual([]);
    await on.auth.organisations.setRole(org.place, third.id, 'viewer');
  }
});
