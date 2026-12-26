import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { start } from './start.ts';

let on: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  on = await start();
});
afterAll(() => on?.t.stop());
beforeEach(() => on.pass(1));

describe('recovery codes', () => {
  it('each work once, and the owner is told', async () => {
    const { email, recoveryCodes, orgId } = await on.ready();
    const [first = '', second = ''] = recoveryCodes;
    const done = await on.recover((await on.signIn(email)).session, first.toUpperCase());
    expect(done.session.strength).toBe('full');
    expect((await on.post()).map((m) => m.subject)).toEqual(['A recovery code was used for your ChurnGrid account']);
    expect(await on.trail(orgId)).toContain('signin.ok: Signed in with a password and a recovery code. 7 left');
    const { session } = await on.signIn(email);
    expect((await on.fault(on.recover(session, first))).faults[0]?.field).toBe('recovery');
    await on.recover(session, second);
  });
  it('of one person do not work for another', async () => {
    const [a, b] = [await on.ready(), await on.ready()];
    const { session } = await on.signIn(b.email);
    expect((await on.fault(on.recover(session, a.recoveryCodes[0] ?? ''))).kind).toBe('form');
  });
});

describe('a trusted device', () => {
  const trusted = async () => {
    const who = await on.ready();
    const { device } = await on.give((await on.signIn(who.email)).session, on.code(who.key), true);
    return { ...who, device: device?.secret ?? '' };
  };
  const allow = (orgId: string, days: number, hours = 12) =>
    on.t.asAdmin(
      (admin) =>
        admin`update churngrid.organisations set trust_days = ${days}, session_hours = ${hours} where id = ${orgId}`,
    );

  it('needs only the password for 30 days', async () => {
    const { email, device } = await trusted();
    expect((await on.signIn(email, device)).session.strength).toBe('full');
    expect((await on.signIn(email)).session.strength).toBe('password');
    expect((await on.fault(on.auth.signIn({ email, password: 'wrong password 1' }, on.from(), device))).kind).toBe(
      'refused',
    );
    on.pass(30 * 24 * 60 - 5);
    expect((await on.signIn(email, device)).session.strength).toBe('full');
    on.pass(10);
    expect((await on.signIn(email, device)).session.strength).toBe('password');
  });
  it('is worth nothing to somebody else', async () => {
    const [a, b] = [await trusted(), await on.ready()];
    expect((await on.signIn(b.email, a.device)).session.strength).toBe('password');
  });
  it('follows what the organisation allows today', async () => {
    const { email, device, orgId, key } = await trusted();
    await allow(orgId, 0, 4);
    const { session } = await on.signIn(email, device);
    expect(session.strength).toBe('password');
    const done = await on.give(session, on.code(key, 1), true);
    expect(done.device).toBeUndefined();
    expect(done.session.expiresAt.getTime() - on.now()).toBe(4 * 60 * 60_000);
    await allow(orgId, 7);
    expect((await on.signIn(email, device)).session.strength).toBe('full');
    on.pass(7 * 24 * 60);
    expect((await on.signIn(email, device)).session.strength).toBe('password');
  });
  it('is forgotten when the password is replaced', async () => {
    const { email, device } = await trusted();
    await on.auth.forgot({ email }, on.from());
    const link = (await on.post()).at(-1)?.text.match(/#(\S+)/)?.[1] ?? '';
    await on.auth.reset(link, 'a brand new password 9', on.from());
    const { session } = await on.auth.signIn({ email, password: 'a brand new password 9' }, on.from(), device);
    expect(session.strength).toBe('password');
  });
});
