import { newId } from '@churngrid/contract';
import { and, eq, isNull, lt, sql, type Tenant, type Tx } from '@churngrid/db';
import { asPeople, authenticators, recoveryCodes, trustedDevices, type users } from '@churngrid/db/people';
import { AuthFault, type Core, FORM, type From, lockedFor, person, type Session, type SignedIn } from './core.ts';
import { deviceName, fingerprint, newSecret } from './secrets.ts';
import { newKey, newRecoveryCode, plainRecoveryCode, setUpLink, stepOf } from './totp.ts';
import { count, forget, PERSON } from './tries.ts';

const PURPOSE = 'authenticator.key';
const DAY = 24 * 60 * 60_000;
const RECOVERY_CODES = 8;
const WRONG = {
  code: 'That code is not right, or it was used already. Codes change every 30 seconds, so use the newest one.',
  recovery: 'That recovery code is not right, or it was used already.',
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

/** The second step of signing in (FR-14 to FR-16). Everyone has one, and nothing opens without it. */
export class SecondStep {
  readonly #core: Core;
  constructor(core: Core) {
    this.#core = core;
  }

  /** What a person does next, and for how many days they may trust their device. */
  async next(session: Session): Promise<{ next: 'set-up' | 'code' | 'ready'; trustDays: number }> {
    const { trustDays } = await this.#core.limits(session.user.id);
    if (session.strength === 'full') return { next: 'ready', trustDays };
    const active = await this.#core.people((tx) => find(tx, session.user.id, 'active'));
    return { next: active ? 'code' : 'set-up', trustDays };
  }

  /** Makes a key for an authenticator app. Asking again in the same sign-in gives the same one, so a page can be reloaded. */
  async begin(session: Session, from: From): Promise<{ key: string; link: string }> {
    const { id: userId, email } = session.user;
    const [org] = await this.#core.organisationsOf(userId);
    if (!org) throw new AuthFault('refused', 'You do not belong to an organisation. Ask an owner to invite you again.');
    const give = (key: string) => ({ key, link: setUpLink(key, email) });
    const waiting = await this.#core.people(async (tx) => {
      if (await find(tx, userId, 'active')) throw setUpAlready();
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
    if (waiting) {
      const old: Tenant = { orgId: waiting.orgId, actor: person(userId, from) };
      await this.#core.o.db.withTenant(old, (tx) => this.#core.o.vault.discard(tx, waiting.sealedId));
    }
    return give(key);
  }

  /** The first code from a new app. Gives the recovery codes, which can never be shown again (FR-15). */
  async confirm(session: Session, code: string, from: From): Promise<SignedIn & { recoveryCodes: string[] }> {
    const { user } = session;
    const { now, last } = await this.#mayTry(session, from);
    const { active, waiting } = await this.#core.people(async (tx) => ({
      active: await find(tx, user.id, 'active'),
      waiting: await find(tx, user.id, 'waiting'),
    }));
    if (active) throw setUpAlready();
    if (waiting?.sessionId !== session.id)
      throw new AuthFault('refused', 'This was started somewhere else. Reload the page to get a new QR code.');
    const step = stepOf(await this.#open(waiting, user.id, from), code, now);
    if (step === undefined)
      throw await this.#wrong(session, from, now, last, 'code', 'Wrong code while setting up two steps');

    const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
    const { lasts } = await this.#core.limits(user.id);
    const signedIn = await this.#core.people(async (tx) => {
      // Only once, and only the key that was checked, in case another has just taken its place
      const [done] = await tx
        .update(authenticators)
        .set({ state: 'active', usedStep: step, sessionId: null })
        .where(
          and(
            eq(authenticators.userId, user.id),
            eq(authenticators.state, 'waiting'),
            eq(authenticators.sealedId, waiting.sealedId),
          ),
        )
        .returning({ id: authenticators.userId });
      if (!done)
        throw new AuthFault('refused', 'This was started somewhere else. Reload the page to get a new QR code.');
      await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id));
      await tx
        .insert(recoveryCodes)
        .values(codes.map((c) => ({ userId: user.id, hash: fingerprint(plainRecoveryCode(c)) })));
      await forget(tx, 'code', user.id);
      await this.#core.queue(tx, 'protected', { userId: user.id }, now);
      return this.#core.begin(tx, user, 'full', from, now, { lasts, provedAt: now });
    });
    await this.#core.tell(user.id, from, 'mfa.enrolled', 'Authenticator app set up, with eight recovery codes');
    await this.#core.tell(user.id, from, 'signin.ok', 'Signed in and set up two steps');
    return { ...signedIn, recoveryCodes: codes };
  }

  /** A code from the app, or a recovery code. Gives a new session, because the old one was only worth a password. */
  async finish(
    session: Session,
    given: { kind: Kind; code: string; trust: boolean },
    from: From,
  ): Promise<SignedIn & { device?: { secret: string; days: number } }> {
    const { user } = session;
    const { now, last } = await this.#mayTry(session, from);
    const active = await this.#core.people((tx) => find(tx, user.id, 'active'));
    if (!active) throw new AuthFault('refused', 'Set up an authenticator app first.');
    const step = given.kind === 'code' ? stepOf(await this.#open(active, user.id, from), given.code, now) : undefined;
    const { lasts, trustDays } = await this.#core.limits(user.id);

    const done = await this.#core.people(async (tx) => {
      const how =
        given.kind === 'code'
          ? await this.#useCode(tx, user.id, step)
          : await this.#useRecovery(tx, user.id, given.code, now);
      if (!how) return undefined;
      await forget(tx, 'code', user.id);
      const signedIn = await this.#core.begin(tx, user, 'full', from, now, { lasts, provedAt: now });
      if (!given.trust || trustDays === 0) return { how, signedIn };
      const secret = newSecret();
      await tx.insert(trustedDevices).values({
        id: newId('device'),
        hash: fingerprint(secret),
        userId: user.id,
        device: deviceName(from.agent),
        createdAt: now,
        seenAt: now,
      });
      return { how: `${how}. Trusted this device`, signedIn: { ...signedIn, device: { secret, days: trustDays } } };
    });
    if (!done) {
      const why =
        given.kind === 'recovery'
          ? 'Wrong recovery code'
          : step === undefined
            ? 'Wrong authenticator code'
            : 'Authenticator code used twice';
      throw await this.#wrong(session, from, now, last, given.kind, why);
    }
    await this.#core.tell(user.id, from, 'signin.ok', done.how);
    return done.signedIn;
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

  /** Remembers the 30 seconds a code was for. The same code, and any before it, is refused from then on. */
  async #useCode(tx: Tx, userId: string, step: number | undefined): Promise<string | undefined> {
    if (step === undefined) return undefined;
    const [used] = await tx
      .update(authenticators)
      .set({ usedStep: step })
      .where(
        and(eq(authenticators.userId, userId), eq(authenticators.state, 'active'), lt(authenticators.usedStep, step)),
      )
      .returning({ id: authenticators.userId });
    return used && 'Signed in with a password and authenticator code';
  }

  async #useRecovery(tx: Tx, userId: string, code: string, now: Date): Promise<string | undefined> {
    const [used] = await tx
      .update(recoveryCodes)
      .set({ usedAt: now })
      .where(
        and(
          eq(recoveryCodes.userId, userId),
          eq(recoveryCodes.hash, fingerprint(plainRecoveryCode(code))),
          isNull(recoveryCodes.usedAt),
        ),
      )
      .returning({ id: recoveryCodes.userId });
    if (!used) return undefined;
    await this.#core.queue(tx, 'recovery', { userId }, now);
    const left = await tx.$count(recoveryCodes, and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
    return `Signed in with a password and a recovery code. ${left} left`;
  }

  /** Counts a try before anything is looked at, and stops one that is over the limit (FR-17). */
  async #mayTry(session: Session, from: From): Promise<{ now: Date; last: boolean }> {
    const now = this.#core.o.now();
    if (session.strength === 'full') throw new AuthFault('refused', 'You are signed in already.');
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
