import { SoftKey, type SoftKeyFaults } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../src/index.ts';
import { fromBase32 } from '../src/totp.ts';
import { start } from './start.ts';

const HOME = 'https://churngrid.example';
let on: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  on = await start();
});
afterAll(() => on?.t.stop());
beforeEach(() => on.pass(1));

const add = async (session: Session, key = new SoftKey(HOME), faults: SoftKeyFaults = {}, name = 'Work laptop') => {
  const answer = key.register(await on.auth.passkeys.beginAdd(session, name), faults);
  await on.auth.passkeys.add(session, { name, answer }, on.from());
  return key;
};
const signIn = async (key: SoftKey, faults: SoftKeyFaults = {}) =>
  on.auth.passkeys.signIn(key.answer(await on.auth.passkeys.beginSignIn(on.from()), faults), on.from());
/** The same session as the API would read it for the next request. */
const reread = async (secret: string) => {
  const session = await on.auth.session(secret, on.from());
  if (!session) throw new Error('The session is over');
  return session;
};

describe('a passkey', () => {
  it('signs in alone, as both steps, and its owner is told when it is added', async () => {
    const who = await on.ready();
    const key = await add(who.session);
    expect((await on.post()).map((m) => m.subject)).toEqual(['A passkey was added to your ChurnGrid account']);
    const { session } = await signIn(key);
    expect(session).toMatchObject({ strength: 'full', user: { email: who.email } });
    expect(await on.trail(who.orgId)).toEqual(
      expect.arrayContaining(['passkey.added: Added a passkey', 'signin.ok: Signed in with a passkey']),
    );
    const { passkeys } = await on.auth.account.read(session);
    expect(passkeys).toMatchObject([{ name: 'Work laptop', usedAt: new Date(on.now()) }]);
  });
  it('does not get round company sign-on where that is required', async () => {
    const who = await on.ready();
    const key = await add(who.session);
    const keeper = (await on.ready()).session.user.id;
    await on.t.asAdmin(async (sql) => {
      await sql`insert into churngrid.domains (org_id, name, record, proved_at)
        values (${who.orgId}, 'harbour.example', ${'x'.repeat(40)}, now())`;
      await sql`insert into churngrid.sso_connections
        (org_id, protocol, name, issuer, entry, certificates, tested_at, is_on, required, keeper)
        values (${who.orgId}, 'saml', 'Harbour ID', 'x', 'x', '{x}', now(), true, true, ${keeper})`;
    });
    expect((await on.fault(signIn(key))).message).toContain('asks everyone to use company sign-on');
  });
  it.each<[string, SoftKeyFaults]>([
    ['made for another site', { origin: 'https://churngrid.example.evil.example' }],
    ['made for another address', { host: 'evil.example' }],
    ['given without a fingerprint, face or PIN', { verified: false }],
    ['from a copy that is behind the real one', { counter: 1 }],
  ])('is refused when the answer is %s', async (_, faults) => {
    const { session } = await on.ready();
    const key = await add(session);
    await signIn(key);
    expect((await on.fault(signIn(key, faults))).kind).toBe('refused');
    await signIn(key);
  });
  it('cannot be added with such an answer either, nor without a name', async () => {
    const { session } = await on.ready();
    for (const faults of [{ origin: 'https://evil.example' }, { host: 'evil.example' }, { verified: false }])
      expect((await on.fault(add(session, undefined, faults))).kind).toBe('refused');
    expect((await on.fault(add(session, undefined, {}, '  '))).faults[0]?.field).toBe('name');
    expect((await on.auth.account.read(session)).passkeys).toEqual([]);
  });
  it('gives answers that work once, for five minutes, and only for what was asked', async () => {
    const { session } = await on.ready();
    const key = await add(session);
    const { passkeys } = on.auth;
    const answer = key.answer(await passkeys.beginSignIn(on.from()));
    await passkeys.signIn(answer, on.from());
    expect((await on.fault(passkeys.signIn(answer, on.from()))).kind).toBe('refused');
    const late = await passkeys.beginSignIn(on.from());
    on.pass(6);
    expect((await on.fault(passkeys.signIn(key.answer(late), on.from()))).kind).toBe('refused');
    // One that was asked before a risky change does not sign anybody in
    const again = await passkeys.beginAgain(session);
    expect((await on.fault(passkeys.signIn(key.answer(again), on.from()))).kind).toBe('refused');
    // Nor does one that we never asked for
    const made = { challenge: Buffer.alloc(32, 7).toString('base64url') };
    expect((await on.fault(passkeys.signIn(key.answer(made), on.from()))).kind).toBe('refused');
  });
  it('belongs to one person, who alone can remove it', async () => {
    const [a, b] = [await on.ready(), await on.ready()];
    const key = await add(a.session);
    expect((await on.fault(add(b.session, key))).message).toContain('in use already');
    const [mine] = (await on.auth.account.read(a.session)).passkeys;
    await on.auth.passkeys.remove(b.session, mine?.id ?? '', on.from());
    await signIn(key);
    await on.auth.passkeys.remove(a.session, mine?.id ?? '', on.from());
    expect((await on.fault(signIn(key))).kind).toBe('refused');
    expect(await on.trail(a.orgId)).toContain('passkey.removed: Removed a passkey');
  });
});

describe('a risky change', () => {
  it('asks again after 10 minutes, for a code, a recovery code or a passkey', async () => {
    const who = await on.ready();
    const key = await add(who.session);
    const proves: [string, (s: Session) => Promise<void>][] = [
      ['a code', (s) => on.auth.second.again(s, { kind: 'code', code: on.code(who.key) }, on.from())],
      [
        'a recovery code',
        (s) => on.auth.second.again(s, { kind: 'recovery', code: who.recoveryCodes[0] ?? '' }, on.from()),
      ],
      [
        'a passkey',
        async (s) => on.auth.passkeys.again(s, key.answer(await on.auth.passkeys.beginAgain(s)), on.from()),
      ],
    ];
    for (const [name, prove] of proves) {
      on.pass(8.9);
      on.auth.recentlyProved(await reread(who.secret));
      on.pass(1.2);
      const old = await reread(who.secret);
      expect(() => on.auth.recentlyProved(old), name).toThrow('Confirm that it is you');
      for (const change of [
        () => on.auth.passkeys.beginAdd(old, 'Work laptop'),
        () => on.auth.second.begin(old, on.from()),
        () => on.auth.second.newCodes(old, on.from()),
      ])
        expect((await on.fault(change())).kind, name).toBe('again');
      await prove(old);
      on.auth.recentlyProved(await reread(who.secret));
    }
  });
  it('asks straight away on a trusted device, where no code was given', async () => {
    const who = await on.ready();
    const { device } = await on.give((await on.signIn(who.email)).session, on.code(who.key), true);
    const { session } = await on.signIn(who.email, device?.secret);
    expect(session.strength).toBe('full');
    expect(() => on.auth.recentlyProved(session)).toThrow();
  });
  it('is not let through by somebody else’s passkey, or by a code used before', async () => {
    const [a, b] = [await on.ready(), await on.ready()];
    const theirs = await add(b.session);
    on.pass(11);
    const session = await reread(a.secret);
    const answer = theirs.answer(await on.auth.passkeys.beginAgain(session));
    expect((await on.fault(on.auth.passkeys.again(session, answer, on.from()))).kind).toBe('refused');
    const code = on.code(a.key);
    await on.auth.second.again(session, { kind: 'code', code }, on.from());
    expect((await on.fault(on.auth.second.again(session, { kind: 'code', code }, on.from()))).kind).toBe('form');
  });
});

describe('moving to a new phone', () => {
  it('keeps the old one working until the new one is confirmed, then ends everything that relied on it', async () => {
    const who = await on.ready();
    const { device } = await on.give((await on.signIn(who.email)).session, on.code(who.key), true);
    const elsewhere = await on.signIn(who.email, device?.secret);
    on.pass(1);
    const { key } = await on.auth.second.begin(who.session, on.from());
    expect(key).not.toBe(who.key);
    // Nothing has changed yet
    await on.auth.second.again(who.session, { kind: 'code', code: on.code(who.key) }, on.from());

    const done = await on.auth.second.confirm(who.session, on.code(key), on.from());
    expect(await on.auth.session(elsewhere.secret, on.from())).toBeUndefined();
    expect(await on.auth.session(who.secret, on.from())).toBeUndefined();
    expect((await on.signIn(who.email, device?.secret)).session.strength).toBe('password');
    on.pass(1);
    const next = (await on.signIn(who.email)).session;
    expect((await on.fault(on.give(next, on.code(who.key)))).kind).toBe('form');
    expect((await on.fault(on.recover(next, who.recoveryCodes[0] ?? ''))).kind).toBe('form');
    await on.give(next, on.code(key));
    expect(done.recoveryCodes).toHaveLength(8);
    expect((await on.post()).map((m) => m.subject)).toContain('Your ChurnGrid codes moved to a new phone');
    expect(await on.trail(who.orgId)).toContain('mfa.changed: Moved two-step sign-in to a new phone');
    // The old key is gone, not only unused
    const sealed = await on.t.asAdmin(
      (admin) => admin`select count(*)::int as n from churngrid.sealed_values where org_id = ${who.orgId}`,
    );
    expect(sealed[0]?.n).toBe(1);
    expect(fromBase32(key)).toHaveLength(20);
  });
});

describe('your account', () => {
  it('makes new recovery codes, and the old set stops working', async () => {
    const who = await on.ready();
    const codes = await on.auth.second.newCodes(who.session, on.from());
    expect(await on.auth.account.read(who.session)).toMatchObject({ recoveryCodesLeft: 8 });
    const { session } = await on.signIn(who.email);
    expect((await on.fault(on.recover(session, who.recoveryCodes[0] ?? ''))).kind).toBe('form');
    await on.recover(session, codes[0] ?? '');
    expect(await on.auth.account.read(who.session)).toMatchObject({ recoveryCodesLeft: 7 });
  });
  it('lists sessions and trusted devices, and ends only the person’s own', async () => {
    const [who, other] = [await on.ready(), await on.ready()];
    const second = await on.give((await on.signIn(who.email)).session, on.code(who.key), true);
    on.pass(1);
    const third = await on.give((await on.signIn(who.email)).session, on.code(who.key));
    const { account } = on.auth;
    const { sessions, devices } = await account.read(who.session);
    expect(sessions).toHaveLength(3);
    expect(sessions.filter((s) => s.here).map((s) => s.id)).toEqual([who.session.id]);
    expect(devices).toMatchObject([{ device: 'Firefox on Windows' }]);

    expect(await account.endSessions(other.session, on.from(), second.session.id)).toBe(0);
    await account.forgetDevice(other.session, devices[0]?.id ?? '', on.from());
    expect((await account.read(who.session)).devices).toHaveLength(1);

    expect(await account.endSessions(who.session, on.from(), second.session.id)).toBe(1);
    expect(await on.auth.session(second.secret, on.from())).toBeUndefined();
    expect(await on.auth.session(third.secret, on.from())).toBeDefined();
    expect(await account.endSessions(who.session, on.from())).toBe(1);
    expect(await on.auth.session(who.secret, on.from())).toBeDefined();
    await account.forgetDevice(who.session, devices[0]?.id ?? '', on.from());
    expect((await on.signIn(who.email, second.device?.secret)).session.strength).toBe('password');
    expect(await on.trail(who.orgId)).toEqual(
      expect.arrayContaining(['session.ended: Signed out 1 other device', 'session.ended: Stopped trusting a device']),
    );
  });
});
