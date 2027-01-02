import { newId } from '@churngrid/contract';
import { and, eq, isNull, lt, sql, type Tenant, type Tx } from '@churngrid/db';
import {
  asPeople,
  authenticators,
  passkeys,
  recoveryCodes,
  sessions,
  trustedDevices,
  type users,
} from '@churngrid/db/people';
import { AuthFault, type Core, FORM, type From, lockedFor, person, type Session, type SignedIn } from './core.ts';
import { deviceName, fingerprint, newSecret } from './secrets.ts';
import { newKey, newRecoveryCode, plainRecoveryCode, setUpLink, stepOf } from './totp.ts';
import { count, forget, PERSON } from './tries.ts';

export const PURPOSE = 'authenticator.key';
const DAY = 24 * 60 * 60_000;
const RECOVERY_CODES = 8;
const WRONG = {
  code: 'That code is not right, or it was used already. Codes change every 30 seconds, so use the newest one.',
  recovery: 'That recovery code is not right, or it was used already. Use another one.',
};
type Kind = keyof typeof WRONG;
type State = 'waiting' | 'active';

const find = async (tx: Tx, userId: string, state: State) => {
  const [row] = await tx
    .select()
    .from(authenticators)
    .where(and(eq(authenticators.userId, userId), eq(authenticators.state, state)));
  return row;
};
const setUpAlready = () => new AuthFault('refused', 'An authenticator app is set up already. Enter its code instead.');

const startedElsewhere = () =>
  new AuthFault('refused', 'This was started somewhere else. Load the page again to get a new QR code.');

/** The second step of signing in (FR-14 to FR-16). Everyone has one, and nothing opens without it. */
export class SecondStep {
  readonly #core: Core;
  constructor(core: Core) {
    this.#core = core;
  }

  /** What a person does next, for how many days they may trust their device, and whether they have a passkey to offer. */
  async next(session: Session): Promise<{ next: 'set-up' | 'code' | 'ready'; trustDays: number; hasPasskey: boolean }> {
    const { trustDays } = await this.#core.limits(session.user.id, session.through);
    const mine = eq(passkeys.userId, session.user.id);
    const hasPasskey = (await this.#core.people((tx) => tx.$count(passkeys, mine))) > 0;
    if (session.strength === 'full') return { next: 'ready', trustDays, hasPasskey };
    const active = await this.#core.people((tx) => find(tx, session.user.id, 'active'));
    return { next: active ? 'code' : 'set-up', trustDays, hasPasskey };
  }

  /** Makes a key for an authenticator app. Asking again in the same sign-in gives the same one, so a page can be reloaded. */
  async begin(session: Session, from: From): Promise<{ key: string; link: string }> {
    const { id: userId, email } = session.user;
    this.#core.own(session);
    const [org] = await this.#core.belongs(userId);
    if (!org) throw new AuthFault('refused', 'You do not belong to an organisation. Ask an Owner to invite you again.');
    const give = (key: string) => ({ key, link: setUpLink(key, email) });
    const waiting = await this.#core.people(async (tx) => {
      if (await find(tx, userId, 'active')) this.#mayMove(session);
      return find(tx, userId, 'waiting');
    });
    if (waiting?.sessionId === session.id) return give(await this.#open(waiting, userId, from));

    const key = newKey();
    const tenant: Tenant = { orgId: org.id, actor: person(userId, from) };
    await this.#core.o.db.withTenant(tenant, async (tx) => {
      const sealedId = await this.#core.o.vault.seal(tx, tenant, PURPOSE, key);
      const values = { orgId: org.id, sealedId, sessionId: session.id, createdAt: this.#core.o.now() };
      await asPeople(tx, () =>
        tx
          .insert(authenticators)
          .values({ userId, state: 'waiting', ...values })
          .onConflictDoUpdate({ target: [authenticators.userId, authenticators.state], set: values }),
      );
    });
    if (waiting) await this.#discard(waiting, userId, from);
    return give(key);
  }

  /**
   * The first code from a new app. Gives the recovery codes, which can never be shown again (FR-15).
   * On a move to a new phone, this is the moment the old one stops working (FR-20).
   */
  async confirm(session: Session, code: string, from: From): Promise<SignedIn & { recoveryCodes: string[] }> {
    const { user } = session;
    this.#core.own(session);
    const { now, last } = await this.#mayTry(session, from);
    const { active, waiting } = await this.#core.people(async (tx) => ({
      active: await find(tx, user.id, 'active'),
      waiting: await find(tx, user.id, 'waiting'),
    }));
    if (active) this.#mayMove(session);
    if (waiting?.sessionId !== session.id) throw startedElsewhere();
    const step = stepOf(await this.#open(waiting, user.id, from), code, now);
    if (step === undefined)
      throw await this.#wrong(session, from, now, last, 'code', 'Wrong code while setting up a second step');

    const { lasts } = await this.#core.limits(user.id);
    const done = await this.#core.people(async (tx) => {
      // Before the new one takes its place. Without one to remove, a first set-up that is overtaken fails below
      if (active) await tx.delete(authenticators).where(eq(authenticators.sealedId, active.sealedId));
      // Only once, and only the key that was checked, in case another has just taken its place
      const [placed] = await tx
        .update(authenticators)
        .set({ state: 'active', usedStep: step, sessionId: null, createdAt: now })
        .where(and(eq(authenticators.state, 'waiting'), eq(authenticators.sealedId, waiting.sealedId)))
        .returning({ id: authenticators.userId });
      if (!placed) throw startedElsewhere();
      if (active) {
        // The old phone may be lost, so nothing that relied on it goes on
        await tx.delete(trustedDevices).where(eq(trustedDevices.userId, user.id));
        await tx.delete(sessions).where(eq(sessions.userId, user.id));
      }
      const codes = await this.#makeCodes(tx, user.id);
      await forget(tx, 'code', user.id);
      await this.#core.queue(tx, active ? 'moved' : 'protected', { userId: user.id }, now);
      const signedIn = await this.#core.begin(tx, user, 'full', from, now, { lasts, provedAt: now });
      return { ...signedIn, recoveryCodes: codes };
    });
    if (active) {
      await this.#discard(active, user.id, from);
      await this.#core.tell(user.id, from, 'mfa.changed', 'Moved the second step to a new phone');
    } else {
      await this.#core.tell(user.id, from, 'mfa.enrolled', 'Authenticator app set up, with eight recovery codes');
      await this.#core.tell(user.id, from, 'signin.ok', 'Signed in and set up a second step');
    }
    return done;
  }

  /** A new set of recovery codes. The old set stops working (FR-15). */
  async newCodes(session: Session, from: From): Promise<string[]> {
    this.#core.own(session);
    this.#core.recentlyProved(session);
    const { id: userId } = session.user;
    const codes = await this.#core.people(async (tx) => {
      await this.#core.queue(tx, 'new-codes', { userId }, this.#core.o.now());
      return this.#makeCodes(tx, userId);
    });
    await this.#core.tell(userId, from, 'mfa.codes', 'Made new recovery codes. The old ones stopped working');
    return codes;
  }

  /** Asked of somebody who is signed in, before a risky change (FR-18). */
  async again(session: Session, given: { kind: Kind; code: string }, from: From): Promise<void> {
    this.#core.own(session);
    const { now, last } = await this.#mayTry(session, from);
    const used = await this.#use(session, given, from, now);
    if ('wrong' in used) throw await this.#wrong(session, from, now, last, given.kind, used.wrong);
    await this.#core.people(async (tx) => {
      await forget(tx, 'code', session.user.id);
      await this.#core.proved(tx, session.id);
    });
  }

  /** A code from the app, or a recovery code. Gives a new session, because the old one was only worth a password. */
  async finish(
    session: Session,
    given: { kind: Kind; code: string; trust: boolean },
    from: From,
  ): Promise<SignedIn & { device?: { secret: string; days: number } }> {
    const { user } = session;
    if (session.strength === 'full') throw new AuthFault('refused', 'You are signed in already.');
    const { now, last } = await this.#mayTry(session, from);
    const used = await this.#use(session, given, from, now);
    if ('wrong' in used) throw await this.#wrong(session, from, now, last, given.kind, used.wrong);
    const { lasts, trustDays } = await this.#core.limits(user.id);
    const trust = given.trust && trustDays > 0;
    const done = await this.#core.people(async (tx) => {
      await forget(tx, 'code', user.id);
      const signedIn = await this.#core.begin(tx, user, 'full', from, now, { lasts, provedAt: now });
      if (!trust) return signedIn;
      const secret = newSecret();
      await tx.insert(trustedDevices).values({
        id: newId('device'),
        hash: fingerprint(secret),
        userId: user.id,
        device: deviceName(from.agent),
        createdAt: now,
        seenAt: now,
      });
      return { ...signedIn, device: { secret, days: trustDays } };
    });
    await this.#core.tell(
      user.id,
      from,
      'signin.ok',
      `Signed in with a password and ${used.how}${trust ? '. Trusted this device' : ''}`,
    );
    return done;
  }

  /** Signs in without a code on a device that was trusted, for as long as every organisation of the person allows today. */
  async trusted(user: typeof users.$inferSelect, secret: string, from: From, now: Date): Promise<SignedIn | undefined> {
    const { lasts, trustDays } = await this.#core.limits(user.id);
    if (trustDays === 0) return undefined;
    const signedIn = await this.#core.people(async (tx) => {
      if (!(await find(tx, user.id, 'active'))) return undefined;
      const since = new Date(now.getTime() - trustDays * DAY).toISOString();
      const [device] = await tx
        .update(trustedDevices)
        .set({ seenAt: now })
        .where(
          and(
            eq(trustedDevices.hash, fingerprint(secret)),
            eq(trustedDevices.userId, user.id),
            sql`${trustedDevices.createdAt} > ${since}::timestamptz`,
          ),
        )
        .returning({ id: trustedDevices.id });
      return device && this.#core.begin(tx, user, 'full', from, now, { lasts });
    });
    if (signedIn) await this.#core.tell(user.id, from, 'signin.ok', 'Signed in with a password on a trusted device');
    return signedIn;
  }

  async #open(row: typeof authenticators.$inferSelect, userId: string, from: From): Promise<string> {
    const tenant: Tenant = { orgId: row.orgId, actor: person(userId, from) };
    return this.#core.o.db.withTenant(tenant, (tx) => this.#core.o.vault.open(tx, tenant, PURPOSE, row.sealedId));
  }

  async #discard(row: typeof authenticators.$inferSelect, userId: string, from: From): Promise<void> {
    const tenant: Tenant = { orgId: row.orgId, actor: person(userId, from) };
    await this.#core.o.db.withTenant(tenant, (tx) => this.#core.o.vault.discard(tx, row.sealedId));
  }

  #mayMove(session: Session): void {
    // A password alone may set up the first one. Another needs a session that has just proved itself
    if (session.strength !== 'full') throw setUpAlready();
    this.#core.recentlyProved(session);
  }

  async #makeCodes(tx: Tx, userId: string): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    await tx.insert(recoveryCodes).values(codes.map((c) => ({ userId, hash: fingerprint(plainRecoveryCode(c)) })));
    return codes;
  }

  /** Uses a code up. Says how it went in the words of the audit trail. */
  async #use(
    session: Session,
    given: { kind: Kind; code: string },
    from: From,
    now: Date,
  ): Promise<{ how: string } | { wrong: string }> {
    const { id: userId } = session.user;
    const active = await this.#core.people((tx) => find(tx, userId, 'active'));
    if (!active) throw new AuthFault('refused', 'Set up an authenticator app first.');
    if (given.kind === 'recovery') {
      const left = await this.#core.people((tx) => this.#useRecovery(tx, userId, given.code, now));
      return left === undefined ? { wrong: 'Wrong recovery code' } : { how: `a recovery code, ${left} left` };
    }
    const step = stepOf(await this.#open(active, userId, from), given.code, now);
    if (step === undefined) return { wrong: 'Wrong authenticator code' };
    // Remembers the 30 seconds it was for. The same code, and any before it, is refused from then on
    const [used] = await this.#core.people((tx) =>
      tx
        .update(authenticators)
        .set({ usedStep: step })
        .where(and(eq(authenticators.sealedId, active.sealedId), lt(authenticators.usedStep, step)))
        .returning({ id: authenticators.userId }),
    );
    return used ? { how: 'an authenticator code' } : { wrong: 'Authenticator code used twice' };
  }

  /** How many are left, or undefined when it was not one of them. */
  async #useRecovery(tx: Tx, userId: string, code: string, now: Date): Promise<number | undefined> {
    const mine = and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt));
    const [used] = await tx
      .update(recoveryCodes)
      .set({ usedAt: now })
      .where(and(mine, eq(recoveryCodes.hash, fingerprint(plainRecoveryCode(code)))))
      .returning({ id: recoveryCodes.userId });
    if (!used) return undefined;
    await this.#core.queue(tx, 'recovery', { userId }, now);
    return tx.$count(recoveryCodes, mine);
  }

  /** Counts a try before anything is looked at, and stops one that is over the limit (FR-17). */
  async #mayTry(session: Session, from: From): Promise<{ now: Date; last: boolean }> {
    const now = this.#core.o.now();
    await this.#core.addressMay(from, now);
    const { lockedUntil, last } = await this.#core.people((tx) => count(tx, 'code', session.user.id, PERSON, now));
    if (lockedUntil) throw lockedFor(lockedUntil, now);
    return { now, last };
  }

  async #wrong(session: Session, from: From, now: Date, last: boolean, kind: Kind, why: string): Promise<AuthFault> {
    const { id: userId } = session.user;
    await this.#core.slowDown(from, now);
    await this.#core.tell(userId, from, 'signin.failed', last ? `${why}. Locked for 15 minutes` : why);
    if (!last) return new AuthFault('form', FORM, { faults: [{ field: kind, message: WRONG[kind] }] });
    await this.#core.people((tx) => this.#core.queue(tx, 'codes', { userId }, now));
    return lockedFor(new Date(now.getTime() + PERSON.lockFor), now);
  }
}
