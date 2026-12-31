import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fromBase32, plainRecoveryCode } from '../src/totp.ts';
import { start } from './start.ts';

let on: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  on = await start();
});
afterAll(() => on?.t.stop());
beforeEach(() => on.pass(1));

describe('setting up', () => {
  it('comes before anything else, and ends with a full session and eight recovery codes', async () => {
    const { email, session, orgId } = await on.join();
    expect(await on.auth.second.next(session)).toEqual({ next: 'set-up', trustDays: 30, hasPasskey: false });
    const { key, link } = await on.auth.second.begin(session, on.from());
    expect(key).toMatch(/^[A-Z2-7]{32}$/);
    expect(new URL(link).searchParams.get('secret')).toBe(key);
    expect(link).toContain(encodeURIComponent(email));
    // A page that is loaded again shows the same QR code
    expect((await on.auth.second.begin(session, on.from())).key).toBe(key);

    const done = await on.auth.second.confirm(session, on.code(key), on.from());
    expect(new Set(done.recoveryCodes).size).toBe(8);
    expect(done.session.strength).toBe('full');
    expect(done.session.expiresAt.getTime() - on.now()).toBe(12 * 60 * 60_000);
    expect(await on.auth.session(done.secret, on.from())).toMatchObject({ strength: 'full' });
    expect(await on.auth.second.next(done.session)).toMatchObject({ next: 'ready' });
    expect((await on.post()).map((m) => m.subject)).toEqual(['Your ChurnGrid account now has a second step']);
    expect(await on.trail(orgId)).toEqual(
      expect.arrayContaining([
        'mfa.enrolled: Authenticator app set up, with eight recovery codes',
        'signin.ok: Signed in and set up a second step',
      ]),
    );
  });
  it('leaves nothing that could be read in the database', async () => {
    const { key, recoveryCodes, secret } = await on.ready();
    const everything = await on.t.asAdmin(async (admin) => {
      const tables = await admin`select tablename from pg_tables where schemaname = 'churngrid'`;
      const rows = await Promise.all(tables.map((r) => admin`select * from churngrid.${admin(r.tablename)}`));
      return JSON.stringify(rows, (_, v) =>
        v?.type === 'Buffer' ? `${Buffer.from(v.data).toString('hex')} ${Buffer.from(v.data).toString('latin1')}` : v,
      );
    });
    expect(everything).toContain('sealed_id');
    for (const value of [
      key,
      fromBase32(key).toString('hex'),
      secret,
      ...recoveryCodes,
      ...recoveryCodes.map(plainRecoveryCode),
    ])
      expect(everything).not.toContain(value);
  });
  it('cannot be done again with only a password', async () => {
    const { email } = await on.ready();
    const { session } = await on.signIn(email);
    expect(await on.auth.second.next(session)).toMatchObject({ next: 'code' });
    expect((await on.fault(on.auth.second.begin(session, on.from()))).message).toContain('set up already');
    expect((await on.fault(on.auth.second.confirm(session, '123456', on.from()))).message).toContain('set up already');
  });
  it('can only be finished by the sign-in that began it', async () => {
    const { email, session } = await on.join();
    const { key } = await on.auth.second.begin(session, on.from());
    const other = (await on.signIn(email)).session;
    expect((await on.fault(on.auth.second.confirm(other, on.code(key), on.from()))).message).toContain(
      'started somewhere else',
    );
    // The other one gets a key of its own, and the first stops working
    const next = await on.auth.second.begin(other, on.from());
    expect(next.key).not.toBe(key);
    expect((await on.fault(on.auth.second.confirm(session, on.code(key), on.from()))).kind).toBe('refused');
    await on.auth.second.confirm(other, on.code(next.key), on.from());
  });
  it('finished twice at once gives one set of recovery codes', async () => {
    const { session } = await on.join();
    const { key } = await on.auth.second.begin(session, on.from());
    const tries = await Promise.allSettled(
      [1, 2, 3].map(() => on.auth.second.confirm(session, on.code(key), on.from())),
    );
    expect(tries.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
  it('stops an organisation from being deleted while it holds the key of a second step', async () => {
    const { orgId } = await on.ready();
    await expect(
      on.t.asAdmin((admin) => admin`delete from churngrid.organisations where id = ${orgId}`),
    ).rejects.toThrow(/authenticators/);
  });
});

describe('giving a code', () => {
  it('works once, also when it is given many times at once', async () => {
    const { email, key, orgId } = await on.ready();
    const { session, secret } = await on.signIn(email);
    const now = on.code(key);
    const tries = await Promise.allSettled([1, 2, 3, 4].map(() => on.give(session, now)));
    expect(tries.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    // The session that was only worth a password is gone
    expect(await on.auth.session(secret, on.from())).toBeUndefined();
    const again = (await on.signIn(email)).session;
    expect((await on.fault(on.give(again, now))).faults[0]?.message).toContain('used already');
    // Nor can one from before it
    expect((await on.fault(on.give(again, on.code(key, -1)))).kind).toBe('form');
    expect((await on.give(again, on.code(key, 1))).session.strength).toBe('full');
    expect(await on.trail(orgId)).toContain('signin.failed: Authenticator code used twice');
  });
  it('refuses the code that set the app up', async () => {
    const { email, session } = await on.join();
    const { key } = await on.auth.second.begin(session, on.from());
    const first = on.code(key);
    await on.auth.second.confirm(session, first, on.from());
    expect((await on.fault(on.give((await on.signIn(email)).session, first))).kind).toBe('form');
  });
  it('locks after five wrong ones, whichever sign-in they come from, and warns that the password is known', async () => {
    const { email, key, orgId } = await on.ready();
    for (let i = 0; i < 4; i++) {
      const { session } = await on.signIn(email);
      expect((await on.fault(on.give(session, on.wrong(key)))).faults).toEqual([
        { field: 'code', message: expect.stringContaining('not right') },
      ]);
    }
    const { session } = await on.signIn(email);
    expect(await on.fault(on.give(session, on.wrong(key)))).toMatchObject({ kind: 'locked', wait: 900 });
    expect((await on.fault(on.give(session, on.code(key)))).kind).toBe('locked');
    expect((await on.post()).map((m) => m.subject)).toEqual(['Someone may know your ChurnGrid password']);
    expect(await on.trail(orgId)).toContain('signin.failed: Wrong authenticator code. Locked for 15 minutes');
    on.pass(16);
    await on.give((await on.signIn(email)).session, on.code(key));
  });
});
