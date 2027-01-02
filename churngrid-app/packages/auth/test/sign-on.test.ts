import type { Role, SignOnFault } from '@churngrid/contract';
import { StandInSaml } from '@churngrid/testing';
import { describe, expect, it } from 'vitest';
import { AuthFault, type Session } from '../src/index.ts';
import {
  comeBack,
  enter,
  google,
  joined,
  type Made,
  next,
  oidc,
  on,
  organisation,
  ready,
  records,
  saml,
  shared,
  signedIn,
  signIn,
  signIn2,
  signOn,
  test,
  useOidc,
  useSaml,
  usual,
  world,
} from './company.ts';

describe.each([
  ['SAML', useSaml],
  ['OpenID Connect', useOidc],
])('coming in through %s', (_, use) => {
  it('makes a member of somebody new, with the first role and no password', async () => {
    const org = await ready(use);
    await signOn().set(org.place, { ...usual, firstRole: 'analyst' });
    const { session, email } = await signedIn(org);
    expect(session).toMatchObject({ strength: 'full', through: org.orgId, user: { email, name: 'Robin Hale' } });
    const { members } = await on.auth.organisations.team(org.place);
    expect(members.find((m) => m.email === email)).toMatchObject({ role: 'analyst', company: true, twoStep: false });
    expect(await on.trail(org.orgId)).toEqual(
      expect.arrayContaining([
        'member.changed: Signed on for the first time and became Analyst',
        'signin.ok: Signed in through company sign-on',
      ]),
    );
    // The second time they are only signed in
    await signedIn(org, email);
    expect((await on.auth.organisations.team(org.place)).members).toHaveLength(2);
    expect((await on.fault(on.signIn(email))).message).toBe('The email or password is not right.');
  });
  it('counts once', async () => {
    const org = await ready(use);
    const email = `once@${org.domain}`;
    const trip = await signOn().begin(email, on.from());
    const answer = trip.address.startsWith(saml.entry)
      ? { saml: saml.answer({ ...StandInSaml.read(trip.address), email }) }
      : { oidc: new URL(oidc.approve(trip.address, email)).search };
    const send = () => signOn().finish(org.orgId, trip.secret, answer, on.from());
    const both = await Promise.all([send(), send()]);
    expect(both.map((b) => b.fault ?? 'in').sort()).toEqual(['in', 'old']);
    expect(await send()).toEqual({ kind: 'sign-in', fault: 'old' });
  });
  it('is refused without the browser that asked, too late, or at another organisation', async () => {
    const [org, other] = [await ready(use), await ready(use)];
    const email = `me@${org.domain}`;
    const trip = await signOn().begin(email, on.from());
    const another = await signOn().begin(email, on.from());
    // Somebody else's answer in this browser, as when a page tries to sign a person in as somebody else
    expect((await comeBack(org.place, { ...trip, secret: another.secret }, email)).fault).toBeOneOf([
      'recipient',
      'token',
    ]);
    expect((await comeBack(org.place, { ...trip, secret: '' }, email)).fault).toBe('old');
    expect((await comeBack(other.place, trip, email)).fault).toBe('old');
    world.ahead = 11 * 60_000;
    expect((await comeBack(org.place, trip, email)).fault).toBe('old');
  });
  it('is refused for a domain that is not proved here', async () => {
    const [org, other] = [await ready(use), await ready(use)];
    expect((await signIn(org, `me@${org.domain}`)).fault).toBeUndefined();
    const trip = await signOn().begin(`me@${org.domain}`, on.from());
    expect(await comeBack(org.place, trip, `me@${other.domain}`)).toEqual({ kind: 'sign-in', fault: 'domain' });
    expect((await on.trail(org.orgId)).find((l) => l.startsWith('signin.failed'))).toContain('outside the domains');
  });
  it('proves that it is them again, for a risky change', async () => {
    const org = await ready(use);
    await signOn().set(org.place, { ...usual, firstRole: 'analyst' });
    const { session, secret, email } = await signedIn(org);
    world.ahead = 11 * 60_000;
    expect(() => on.auth.recentlyProved(session)).toThrow('Confirm that it is you');
    world.ahead = 0;
    const again = async (as: string) => comeBack(org.place, await signOn().beginAgain(session, on.from()), as);
    expect(await again(`else@${org.domain}`)).toEqual({ kind: 'again', fault: 'person' });
    expect(await again(email)).toEqual({ kind: 'again' });
    const now = await on.auth.session(secret, on.from());
    expect(now?.provedAt?.getTime()).toBeGreaterThan(Date.now() - 5000);
  });
});

it('is refused when the provider asked for no new sign-in', async () => {
  const org = await ready();
  const { session, email } = await signedIn(org);
  const again = async (faults: object) =>
    comeBack(org.place, await signOn().beginAgain(session, on.from()), email, faults);
  expect(await again({ signedIn: -30 })).toEqual({ kind: 'again', fault: 'fresh' });
  const old = await signedIn(org, email, { signedIn: -30 });
  expect(() => on.auth.recentlyProved(old.session)).toThrow('Confirm that it is you');
});

it('and changes to the settings wait for one another', async () => {
  const org = await ready();
  const second = `more${next()}.example`;
  const { session, email } = await signedIn(org);
  const member = session.user.id;
  for (let i = 0; i < 4; i++) {
    const done = await Promise.allSettled([
      ...[1, 2, 3].map((n) => signIn(org, `same${i}${n}@${org.domain}`)),
      signOn().set(org.place, { required: i % 2 === 0, keeper: org.owner, firstRole: i % 2 ? 'viewer' : 'analyst' }),
      signOn().set(org.place, { firstRole: 'manager' }),
      signOn().setRules(org.place, { sessionHours: i % 2 ? 4 : 8 }),
      signOn().addDomain(org.place, second),
      on.auth.organisations.setRole(org.place, member, i % 2 ? 'viewer' : 'analyst'),
    ]);
    expect(done.filter((d) => d.status === 'rejected')).toEqual([]);
    await signOn().removeDomain(org.place, second);
  }
  // The last domain goes while somebody comes in and somebody else changes a setting
  const last = await Promise.allSettled([
    signIn(org, `last@${org.domain}`),
    signOn().removeDomain(org.place, org.domain),
    signOn().set(org.place, { firstRole: 'manager' }),
    on.auth.organisations.setRole(org.place, member, 'manager'),
    signIn(org, email),
  ]);
  expect(last.filter((d) => d.status === 'rejected' && !(d.reason instanceof AuthFault))).toEqual([]);
});

it('at Google needs the main domain of the company as well', async () => {
  const org = await ready();
  await useOidc(org.place, google);
  const as = async (hd: string) => {
    google.faults = { claims: { hd } };
    return test(org.place, `it@${org.domain}`);
  };
  expect(await as('primary.example')).toEqual({ kind: 'test', fault: 'company' });
  expect(await as(org.domain)).toEqual({ kind: 'test' });
});

it('is refused when the provider was changed, or sign-on switched off, before the answer was checked', async () => {
  for (const what of [
    (org: Made) => signOn().set(org.place, { on: false }),
    (org: Made) => useOidc(org.place),
    (org: Made) => signOn().removeDomain(org.place, org.domain),
  ]) {
    const org = await ready(useOidc);
    const email = `late@${org.domain}`;
    const { session } = await signedIn(org);
    const [trip, again] = [await signOn().begin(email, on.from()), await signOn().beginAgain(session, on.from())];
    world.meanwhile = () => what(org).finally(() => (world.meanwhile = undefined));
    expect(await comeBack(org.place, trip, email)).toEqual({ kind: 'sign-in', fault: 'off' });
    expect((await comeBack(org.place, again, session.user.email)).fault).toBeOneOf(['off', 'old']);
  }
});

it('writes no more than a hundred refusals an hour to a trail', async () => {
  const org = await ready();
  for (let i = 0; i < 11; i++)
    await Promise.all(Array.from({ length: 10 }, () => signIn(org, `x@${org.domain}`, { until: -10, from: -20 })));
  const failed = await on.t.asAdmin(
    (sql) =>
      sql<
        { text: string }[]
      >`select text from churngrid.ledger_entries where org_id = ${org.orgId} and type = 'signin.failed'`,
  );
  expect(failed).toHaveLength(100);
  expect(failed.filter((l) => l.text.includes('more are not listed'))).toHaveLength(1);
});

describe('who may come in', () => {
  it('is nobody whose address only looks like that of somebody else', async () => {
    const org = await ready();
    const at = org.domain;
    // Full-width letters, a Kelvin sign, and what a web address would drop
    for (const email of [`\uff4fwner@${at}`, `mi\u212ae@${at}`, `owner@\uff46${at.slice(1)}`])
      expect(await signIn2(org, email), email).toEqual({ kind: 'sign-in', fault: 'spelling' });
    for (const email of [`owner@${at}/x`, `owner@${at}#.x.example`, `owner@${at}?x`, `own\u200cer@${at}`])
      expect(await signIn2(org, email), email).toEqual({ kind: 'sign-in', fault: 'email' });
    // Nor to begin with
    const { faults } = await on.fault(signOn().begin(`own\u200cer@${at}`, on.from()));
    expect(faults).toEqual([{ field: 'email', message: 'Enter a full email address.' }]);
  });
  it('is somebody whose company writes its domain in its own letters', async () => {
    const org = await organisation();
    const domain = `b\u00fccher${next()}.example`;
    await signOn().addDomain(org.place, domain);
    const added = (await signOn().read(org.place)).domains.find((d) => d.name !== org.domain);
    records[`_churngrid.${added?.name}`] = [added?.record ?? ''];
    await signOn().checkDomain(org.place, added?.name ?? '');
    await useSaml(org.place);
    await test(org.place, `it@${org.domain}`);
    await signOn().set(org.place, { on: true });
    expect((await signIn(org, `Robin@${domain}`)).signedIn?.session.user.email).toBe(`robin@${added?.name}`);
  });
  it('is nobody whose time at the provider has run out', async () => {
    const org = await ready();
    expect(await signIn(org, `x@${org.domain}`, { sessionUntil: -1 })).toEqual({ kind: 'sign-in', fault: 'time' });
  });
  it('is somebody with an old invitation, which stays for whoever sent it', async () => {
    const org = await ready();
    const email = `old${next()}@${org.domain}`;
    await on.auth.organisations.invite(org.place, { name: 'Dana Reed', email, role: 'admin' });
    await on.t.asAdmin(
      (sql) => sql`update churngrid.invitations set created_at = created_at - interval '8 days',
        expires_at = expires_at - interval '8 days' where email = ${email}`,
    );
    expect((await enter((await signedIn(org, email)).session, org.orgId)).role).toBe('viewer');
    expect((await on.auth.organisations.team(org.place)).invitations).toHaveLength(1);
  });
  it('is nobody whose access is suspended', async () => {
    const org = await ready();
    const { session, email } = await signedIn(org);
    await on.t.asAdmin(
      (sql) => sql`update churngrid.memberships set status = 'suspended' where user_id = ${session.user.id}`,
    );
    expect(await signIn(org, email)).toEqual({ kind: 'sign-in', fault: 'suspended' });
  });
  it('is somebody invited, with the role of the invitation but never Admin or Owner', async () => {
    const org = await ready();
    const invite = async (role: Role) => {
      const email = `${role}${next()}@${org.domain}`;
      await on.auth.organisations.invite(org.place, { name: 'Dana Reed', email, role });
      return email;
    };
    const manager = await signedIn(org, await invite('manager'));
    expect((await enter(manager.session, org.orgId)).role).toBe('manager');
    expect(await signIn(org, await invite('admin'))).toEqual({ kind: 'sign-in', fault: 'invited' });
    expect(await signIn(org, await invite('owner'))).toEqual({ kind: 'sign-in', fault: 'invited' });
    expect((await on.auth.organisations.team(org.place)).invitations).toHaveLength(2);
  });
  it('is nobody new after ChurnGrid went back to a backup, until that was compared', async () => {
    const org = await ready();
    const { email } = await signedIn(org);
    const late = `late${next()}@${org.domain}`;
    await on.t.asAdmin((sql) => sql`update churngrid.notes_kept set line = null`);
    try {
      expect(await signIn(org, late)).toEqual({ kind: 'sign-in', fault: 'compares' });
      // Whoever is a member signs in, and is told inside what it waits for
      const { session } = await signedIn(org, email);
      expect((await on.fault(enter(session, org.orgId))).message).toContain('went back to an earlier backup');
    } finally {
      await on.t.asAdmin((sql) => sql`update churngrid.notes_kept set line = churngrid.line_now()`);
    }
    await signedIn(org, late);
  });
  it('is one person, whatever the letters', async () => {
    const org = await ready();
    const { email, session } = await signedIn(org);
    expect((await signedIn(org, email.toUpperCase())).session.user.id).toBe(session.user.id);
    expect(await signIn(org, email, { attributes: '' })).toMatchObject({ kind: 'sign-in' });
  });
  it.each<[string, string, SignOnFault]>([
    [
      'two emails',
      '<saml:AttributeValue>a@DOMAIN</saml:AttributeValue><saml:AttributeValue>b@DOMAIN</saml:AttributeValue>',
      'email',
    ],
    ['a name for an email', '<saml:AttributeValue>robin</saml:AttributeValue>', 'email'],
  ])('is nobody with %s', async (_, values, why) => {
    const org = await shared();
    const attributes = `<saml:Attribute Name="email">${values.replaceAll('DOMAIN', org.domain)}</saml:Attribute>`;
    expect(await signIn(org, `x@${org.domain}`, { attributes })).toEqual({ kind: 'sign-in', fault: why });
  });
});

describe('a session that came through company sign-on', () => {
  it('opens only that organisation, and nothing of the person’s own', async () => {
    const [org, other] = [await ready(), await organisation()];
    // Somebody who is in both, with a password of their own
    const email = `both@${org.domain}`;
    const mine = await joined(other.place, email);
    const { session, secret } = await signedIn(org, email);
    const from = on.from();
    const places = (s: Session) => on.auth.organisations.list(s, from);
    expect((await places(session)).map((o) => o.id)).toEqual([org.orgId]);
    expect(await on.auth.organisations.enter(session, other.orgId, from)).toBeUndefined();
    expect((await places(mine.session)).map((o) => o.id).sort()).toEqual([org.orgId, other.orgId].sort());

    const seen = await on.auth.account.read(session);
    expect(seen).toMatchObject({ through: true, sessions: [{ here: true, company: true }] });
    expect((await on.auth.account.read(mine.session)).sessions).toHaveLength(2);
    const { passkeys, second, account } = on.auth;
    for (const work of [
      () => passkeys.beginAdd(session, 'Laptop'),
      () => passkeys.add(session, { name: 'Laptop', answer: {} as never }, from),
      () => passkeys.remove(session, 'x', from),
      () => passkeys.beginAgain(session),
      () => passkeys.again(session, {} as never, from),
      () => second.begin(session, from),
      () => second.confirm(session, '000000', from),
      () => second.newCodes(session, from),
      () => second.again(session, { kind: 'code', code: on.code(mine.key) }, from),
      () => account.forgetDevice(session, 'x', from),
    ])
      expect((await on.fault(work())).message).toContain('You came in through company sign-on');
    // Nor does it end the sessions the person has elsewhere, or show in the other organisation's trail
    expect(await account.endSessions(session, from)).toBe(0);
    await on.auth.signOut(session, from);
    expect(await on.auth.session(secret, on.from())).toBeUndefined();
    expect((await on.trail(other.orgId)).filter((l) => /company sign-on|Signed out/.test(l))).toEqual([]);
  });
  it('lasts as long as the organisation says, or less if the provider does', async () => {
    const org = await ready();
    await signOn().setRules(org.place, { sessionHours: 4, trustDays: 0 });
    const minutes = ({ session }: { session: Session }) => (session.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes(await signedIn(org))).toBeCloseTo(240, 0);
    expect(minutes(await signedIn(org, undefined, { sessionUntil: 30 }))).toBeCloseTo(30, 0);
  });
});

describe('when it is required', () => {
  const required = async () => {
    const org = await ready();
    const member = await joined(org.place, `member${next()}@${org.domain}`);
    const guest = await joined(org.place, `guest${next()}@elsewhere.example`);
    await signOn().set(org.place, { ...usual, required: true, keeper: org.owner });
    return { ...org, member, guest };
  };
  it('needs an Owner who keeps a password and a second step', async () => {
    const org = await ready();
    const analyst = await joined(org.place, `a${next()}@${org.domain}`);
    const set = (keeper: string) => on.fault(signOn().set(org.place, { required: true, keeper }));
    expect((await on.fault(signOn().set(org.place, { required: true }))).faults[0]?.field).toBe('keeper');
    expect((await set('')).faults[0]?.field).toBe('keeper');
    expect((await set(analyst.session.user.id)).faults[0]?.field).toBe('keeper');
    const { session } = await signedIn(org);
    await on.t.asAdmin(
      (sql) => sql`update churngrid.memberships set role = 'owner' where user_id = ${session.user.id}`,
    );
    expect((await set(session.user.id)).faults[0]?.message).toContain('a password and a second step');
  });
  it('refuses a right password, and locks the sessions that are open', async () => {
    const { orgId, member, guest, ...org } = await required();
    const { email } = member.session.user;
    const no = await on.fault(on.signIn(email));
    expect(no.message).toContain('asks everyone to use company sign-on');
    // Somebody with a wrong password learns nothing about it
    expect((await on.fault(on.auth.signIn({ email, password: 'wrong password 1' }, on.from()))).message).toBe(
      'The email or password is not right.',
    );
    expect(await on.auth.organisations.enter(member.session, orgId, on.from())).toBeUndefined();
    expect(await on.auth.organisations.list(member.session, on.from())).toMatchObject([
      { id: orgId, company: 'Harbour ID', workspaces: [] },
    ]);
    const { session } = await signedIn(org as unknown as Made, email);
    expect((await enter(session, orgId)).role).toBe('analyst');
    // It is about the domain. Others, and the Owner who keeps other access, come in as before
    expect((await enter(guest.session, orgId)).role).toBe('analyst');
    expect((await enter(org.session, orgId)).role).toBe('owner');
  });
  it('lets that Owner sign in with a password while the provider is down', async () => {
    const { email, key, orgId } = await required();
    world.ahead = 60_000;
    const { session } = await on.signIn(email);
    const done = await on.give(session, on.code(key));
    expect((await enter(done.session, orgId)).role).toBe('owner');
    await signOn().set(await enter(done.session, orgId), { on: false });
  });
  it('never has a keeper who is losing the role at the same moment', async () => {
    const org = await ready();
    const second = await joined(org.place, `owner${next()}@elsewhere.example`, 'owner');
    const other = await enter(second.session, org.orgId);
    for (let i = 0; i < 4; i++) {
      await signOn().set(org.place, { required: false, keeper: second.session.user.id });
      await on.auth.organisations.setRole(org.place, second.session.user.id, 'owner');
      await Promise.allSettled([
        signOn().set(org.place, { required: true }),
        on.auth.organisations.setRole(org.place, second.session.user.id, 'admin'),
      ]);
      const [{ provider, owners }] = [await signOn().read(org.place)];
      expect(provider?.required && !owners.some((o) => o.id === provider.keeper)).toBe(false);
    }
    expect(other.role).toBe('owner');
  });
  it('keeps that Owner in place', async () => {
    const { place, owner, domain } = await required();
    const second = await joined(place, `owner2@${domain}x.example`, 'owner');
    const other = await enter(second.session, place.tenant.orgId);
    for (const work of [
      () => on.auth.organisations.setRole(other, owner, 'admin'),
      () => on.auth.organisations.remove(other, owner),
      () => on.auth.organisations.leave(place),
    ])
      expect((await on.fault(work())).message).toContain('keeps other access');
    await signOn().set(other, { ...usual, required: true, keeper: second.session.user.id });
    await on.auth.organisations.setRole(other, owner, 'admin');
  });
  it('needs no password from somebody invited', async () => {
    const { place, domain } = await required();
    const email = `new${next()}@${domain}`;
    await on.auth.organisations.invite(place, { name: 'Dana Reed', email, role: 'admin' });
    const link = (await on.post()).findLast((m) => m.to === email)?.text.match(/invite#(\S+)/)?.[1] ?? '';
    expect((await on.auth.organisations.look(link)).company).toBe('Harbour ID');
    await on.auth.organisations.accept(link, { name: 'Dana Reed', password: '' }, on.from());
    const { members } = await on.auth.organisations.team(place);
    expect(members.find((m) => m.email === email)).toMatchObject({ role: 'admin' });
  });
});

describe('asking', () => {
  it('says only whether a domain uses it', async () => {
    expect((await on.fault(signOn().begin('me@nobody.example', on.from()))).faults[0]?.message).toContain('not set up');
    expect((await on.fault(signOn().begin('me', on.from()))).faults[0]?.message).toContain('full email');
  });
  it('says so when the provider is down', async () => {
    const org = await ready(useOidc);
    oidc.down = true;
    expect((await on.fault(signOn().begin(`a@${org.domain}`, on.from()))).message).toContain('could not be reached');
    oidc.down = false;
    const email = `a@${org.domain}`;
    const trip = await signOn().begin(email, on.from());
    const { search } = new URL(oidc.approve(trip.address, email));
    oidc.down = true;
    expect(await signOn().finish(org.orgId, trip.secret, { oidc: search }, on.from())).toEqual({
      kind: 'sign-in',
      fault: 'unreachable',
    });
  });
  it('has a limit for one address', async () => {
    const from = { address: '192.0.2.250' };
    const ask = () => on.fault(signOn().begin('me@nobody.example', from));
    for (let i = 0; i < 300; i += 50) await Promise.all(Array.from({ length: 50 }, ask));
    expect((await ask()).kind).toBe('locked');
  });
});
