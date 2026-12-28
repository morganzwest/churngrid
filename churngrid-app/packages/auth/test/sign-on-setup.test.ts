import { describe, expect, it } from 'vitest';
import {
  comeBack,
  enter,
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
  signOn,
  test,
  useOidc,
  useSaml,
  usual,
  world,
} from './company.ts';

describe('a domain', () => {
  it('is proved by its text record, and says what is missing', async () => {
    const { place } = await organisation();
    const domain = `new${next()}.example`;
    await signOn().addDomain(place, ` @${domain.toUpperCase()} `);
    const added = (await signOn().read(place)).domains.find((d) => d.name === domain);
    expect(added).toMatchObject({ proved: false, host: `_churngrid.${domain}` });
    expect(added?.record).toMatch(/^churngrid-verification=.{43}$/);
    const look = () => on.fault(signOn().checkDomain(place, domain));
    expect((await look()).message).toContain('not there yet');
    records[`_churngrid.${domain}`] = ['churngrid-verification=another'];
    expect((await look()).message).toContain('another value');
    records[`_churngrid.${domain}`] = new Error('late');
    expect((await look()).message).toContain('could not be asked');
    records[`_churngrid.${domain}`] = ['something else', added?.record ?? ''];
    await signOn().checkDomain(place, domain);
    expect((await signOn().read(place)).domains.every((d) => d.proved)).toBe(true);
  });
  it.each(['', 'harbour', 'harbour .example', 'https://harbour.example', '10.0.0.1', '-a.example', 'a..example'])(
    'is not “%s”',
    async (name) => {
      const { place } = await shared();
      expect((await on.fault(signOn().addDomain(place, name))).faults[0]?.field).toBe('name');
    },
  );
  it('belongs to one organisation only, which is said only after proof', async () => {
    const [a, b] = [await organisation(), await organisation()];
    await signOn().addDomain(b.place, a.domain);
    const look = () => on.fault(signOn().checkDomain(b.place, a.domain));
    // It has its own text to show, so the other's record proves nothing here
    expect((await look()).message).toContain('another value');
    const mine = (await signOn().read(b.place)).domains.find((d) => d.name === a.domain);
    records[`_churngrid.${a.domain}`] = [a.record, mine?.record ?? ''];
    expect((await look()).message).toContain('Another organisation');
    await signOn().removeDomain(a.place, a.domain);
    await signOn().checkDomain(b.place, a.domain);
  });
  it('that goes while the DNS is asked is not said to be proved', async () => {
    const { place, orgId } = await organisation();
    const domain = `gone${next()}.example`;
    await signOn().addDomain(place, domain);
    const added = (await signOn().read(place)).domains.find((d) => d.name === domain);
    records[`_churngrid.${domain}`] = [added?.record ?? ''];
    world.meanwhile = () => signOn().removeDomain(place, domain);
    await signOn().checkDomain(place, domain);
    expect(await on.trail(orgId)).not.toContain(`sso.changed: Proved the domain ${domain}`);
  });
  it('goes to whoever shows it, once the text record of the one before is gone', async () => {
    const [old, next] = [await ready(), await organisation()];
    const inside = await signedIn(old);
    await signOn().addDomain(next.place, old.domain);
    const mine = (await signOn().read(next.place)).domains.find((d) => d.name === old.domain);
    records[`_churngrid.${old.domain}`] = [mine?.record ?? ''];
    await signOn().checkDomain(next.place, old.domain);
    expect(await signOn().read(old.place)).toMatchObject({ domains: [], provider: { on: false } });
    expect(await on.auth.session(inside.secret, on.from())).toBeUndefined();
    expect(await on.trail(old.orgId)).toContain(
      `sso.changed: Lost the domain ${old.domain}. Its text record is gone, and another organisation proved it`,
    );
  });
  it('that is written with other letters is the same everywhere', async () => {
    const { place } = await organisation();
    await signOn().addDomain(place, 'bücher.example');
    expect((await signOn().read(place)).domains.at(-1)?.name).toBe('xn--bcher-kva.example');
  });
});

describe('setting it up', () => {
  it('needs a fresh proof for every change (FR-18)', async () => {
    const { place } = await ready();
    world.ahead = 11 * 60_000;
    for (const change of [
      () => signOn().addDomain(place, 'late.example'),
      () => signOn().checkDomain(place, 'late.example'),
      () => signOn().removeDomain(place, 'late.example'),
      () => useSaml(place),
      () => signOn().set(place, usual),
      () => signOn().setRules(place, { sessionHours: 4, trustDays: 0 }),
      () => signOn().test(place),
    ])
      expect((await on.fault(change())).kind).toBe('again');
  });
  it('lets only an Owner change the provider, because it decides who can be an Owner', async () => {
    const { place, domain } = await organisation();
    const admin = await joined(place, `admin@${domain}`, 'admin');
    const theirs = await enter(admin.session, place.tenant.orgId);
    expect((await on.fault(useSaml(theirs))).message).toContain('Only an Owner');
  });
  it('fetches metadata from an address, or says to paste it', async () => {
    const { place } = await organisation();
    const give = (metadata: string) => signOn().setProvider(place, { protocol: 'saml', name: 'Harbour ID', metadata });
    await give(saml.issuer);
    const { provider } = await signOn().read(place);
    expect(provider).toMatchObject({ protocol: 'saml', issuer: saml.issuer, on: false, testedAt: null });
    expect(provider?.certificates).toHaveLength(1);
    const no = await on.fault(give('https://nowhere.example/metadata'));
    expect(no.faults[0]).toMatchObject({ field: 'metadata', message: expect.stringContaining('paste') });
    expect((await on.fault(give('hello'))).faults[0]?.field).toBe('metadata');
  });
  it('keeps a client secret sealed and never shows it', async () => {
    const { place, orgId } = await organisation();
    await useOidc(place);
    expect(JSON.stringify(await signOn().read(place))).not.toContain(oidc.secret);
    const values = () =>
      on.t.asAdmin(
        (sql) => sql`select id from churngrid.sealed_values where org_id = ${orgId} and purpose = 'sso.secret'`,
      );
    expect(await values()).toHaveLength(1);
    await useOidc(place);
    expect(await values()).toHaveLength(1);
    expect((await on.trail(orgId)).join()).not.toContain(oidc.secret);
  });
  it('marks each field that is wrong', async () => {
    const { place } = await shared();
    const fields = async (form: object) =>
      (await on.fault(signOn().setProvider(place, { protocol: 'oidc', name: 'A', ...form } as never))).faults.map(
        (f) => f.field,
      );
    expect(await fields({ name: '', issuer: 'http://a.example', clientId: '', secret: ' ' })).toEqual([
      'name',
      'issuer',
      'clientId',
      'secret',
    ]);
    expect(await fields({ issuer: 'https://nowhere.example', clientId: 'a', secret: 'b' })).toEqual(['issuer']);
  });
  it('is switched on only after a test, and off again by new details', async () => {
    const { place, domain, orgId } = await organisation();
    expect((await on.fault(signOn().set(place, usual))).message).toContain('details first');
    await useSaml(place);
    expect((await on.fault(signOn().set(place, usual))).message).toContain('Test sign-on first');
    expect((await on.fault(signOn().begin(`a@${domain}`, on.from()))).faults[0]?.field).toBe('email');
    // A test that fails says exactly why, and is not a test that passed
    expect(await test(place, 'somebody@elsewhere.example')).toEqual({ kind: 'test', fault: 'domain' });
    expect((await on.fault(signOn().set(place, usual))).message).toContain('Test sign-on first');
    expect(await test(place, `it@${domain}`)).toEqual({ kind: 'test' });
    await signOn().set(place, usual);
    const trip = await signOn().begin(`a@${domain}`, on.from());
    await useOidc(place);
    expect((await signOn().read(place)).provider).toMatchObject({ on: false, testedAt: null });
    expect(await comeBack(place, trip, `a@${domain}`)).toEqual({ kind: 'sign-in', fault: 'old' });
    expect((await on.trail(orgId)).filter((l) => l.startsWith('sso.changed'))).toEqual(
      expect.arrayContaining([
        'sso.changed: A test of company sign-on passed',
        'sso.changed: Switched company sign-on on',
        `sso.changed: Proved the domain ${domain}`,
      ]),
    );
  });
  it('goes off with the last proved domain', async () => {
    const { place, domain } = await ready();
    await signOn().removeDomain(place, domain);
    expect((await signOn().read(place)).provider).toMatchObject({ on: false, required: false });
  });
  it('is not required by a page that is older than the switch', async () => {
    const { place } = await ready();
    await signOn().set(place, { on: false });
    expect((await on.fault(signOn().set(place, { required: true }))).message).toContain('on first');
  });
  it('saves the sign-in rules', async () => {
    const { place, orgId } = await organisation();
    await signOn().setRules(place, { sessionHours: 4 });
    await signOn().setRules(place, { trustDays: 0 });
    expect(await signOn().read(place)).toMatchObject({ sessionHours: 4, trustDays: 0 });
    expect(await on.trail(orgId)).toContain('security.changed: Changed the sign-in rules');
  });
});

describe('what a provider vouched for', () => {
  it('ends when it is replaced or switched off, or its domain goes', async () => {
    for (const what of [
      (org: Made) => useSaml(org.place),
      (org: Made) => signOn().set(org.place, { on: false }),
      (org: Made) => signOn().removeDomain(org.place, org.domain),
    ]) {
      const org = await ready();
      const second = `more${next()}.example`;
      await signOn().addDomain(org.place, second);
      const added = (await signOn().read(org.place)).domains.find((d) => d.name === second);
      records[`_churngrid.${second}`] = [added?.record ?? ''];
      await signOn().checkDomain(org.place, second);
      const [one, two] = [await signedIn(org), await signedIn(org, `two@${second}`)];
      await what(org);
      expect(await on.auth.session(one.secret, on.from())).toBeUndefined();
      expect(await on.auth.session(two.secret, on.from())).toBeUndefined();
      // Sessions of people who gave a password go on
      expect(await on.auth.session(org.secret, on.from())).toBeDefined();
    }
  });
  it('cannot change it, so that nobody locks themselves out or the real Owners', async () => {
    const org = await ready();
    const { session } = await signedIn(org);
    await on.t.asAdmin(
      (sql) => sql`update churngrid.memberships set role = 'owner' where user_id = ${session.user.id}`,
    );
    const place = await enter(session, org.orgId);
    for (const work of [
      () => useSaml(place),
      () => signOn().set(place, { on: false }),
      () => signOn().set(place, { keeper: session.user.id }),
      () => signOn().set(place, { required: true, keeper: session.user.id }),
      () => signOn().removeDomain(place, org.domain),
    ])
      expect((await on.fault(work())).message).toContain('Only somebody who signs in with a password');
    // Nor can it make an Owner who does not need the provider any more
    const { organisations } = on.auth;
    for (const work of [
      () => organisations.invite(place, { name: 'Dana Reed', email: 'dana@elsewhere.example', role: 'owner' }),
      () => organisations.setRole(place, org.owner, 'viewer'),
      () => organisations.remove(place, org.owner),
    ])
      expect((await on.fault(work())).message).toContain('Only somebody who signs in with a password');
    await signOn().set(place, { firstRole: 'manager' });
    expect(await test(place, session.user.email)).toEqual({ kind: 'test' });
  });
});

it('shows in a test whether the provider asks people to sign in again', async () => {
  const org = await ready();
  expect((await signOn().read(org.place)).provider?.asksAgain).toBe(true);
  const trip = await signOn().test(org.place);
  expect(await comeBack(org.place, trip, `it@${org.domain}`, { signedIn: -30 })).toEqual({ kind: 'test' });
  expect((await signOn().read(org.place)).provider?.asksAgain).toBe(false);
});
