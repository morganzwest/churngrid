import { newId } from '@churngrid/contract';
import { and, eq, gt, sql, type Tx } from '@churngrid/db';
import { challenges, passkeys, sessions, users } from '@churngrid/db/people';
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { AuthFault, type Core, FORM, type From, lockedFor, MINUTE, type Session, type SignedIn } from './core.ts';
import { fingerprint, newSecret } from './secrets.ts';
import { count } from './tries.ts';

export type { AuthenticationResponseJSON, RegistrationResponseJSON };

type ChallengeKind = 'add' | 'sign-in' | 'again';
/** Ed25519, then what nearly every device has, then older Windows ones. */
const ALGORITHMS = [-8, -7, -257];
/** Asking costs nothing to answer, so this only keeps one address from filling the table. */
const ASKING = { most: 300, within: 15 * MINUTE, lockFor: 15 * MINUTE };
const MOST = 20;

const refused = () => new AuthFault('refused', 'That passkey was not accepted. Try again, or use your password.');

const nameOf = (typed: string): string => {
  const name = typed.trim();
  if (name && name.length <= 60) return name;
  const message = name ? 'Use at most 60 characters.' : 'Give it a name you will recognise.';
  throw new AuthFault('form', FORM, { faults: [{ field: 'name', message }] });
};

/**
 * Passkeys. The device checks a fingerprint, a face or a PIN before it signs, so one counts as both steps (FR-14).
 * It only signs for our own address, which is why there is nothing to give away on a false page.
 */
export class Passkeys {
  readonly #core: Core;
  readonly #origin: string;
  readonly #host: string;
  constructor(core: Core) {
    this.#core = core;
    const { origin, hostname } = new URL(core.o.address);
    this.#origin = origin;
    this.#host = hostname;
  }

  /** Something for a new device to sign. */
  async beginAdd(session: Session, name: string) {
    // Before the device is asked, so that nothing is made there for a form that would be refused
    nameOf(name);
    this.#core.own(session);
    this.#core.recentlyProved(session);
    const { id: userId, email, name: userName } = session.user;
    const mine = await this.#core.people((tx) => tx.select().from(passkeys).where(eq(passkeys.userId, userId)));
    if (mine.length >= MOST) throw new AuthFault('refused', `You have ${MOST} passkeys. Remove one first.`);
    return generateRegistrationOptions({
      rpName: 'ChurnGrid',
      rpID: this.#host,
      userID: new TextEncoder().encode(userId),
      userName: email,
      userDisplayName: userName,
      challenge: await this.#challenge('add', session.id),
      attestationType: 'none',
      excludeCredentials: mine.map((p) => ({ id: p.credentialId, transports: p.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      supportedAlgorithmIDs: ALGORITHMS,
    });
  }

  async add(session: Session, form: { name: string; answer: RegistrationResponseJSON }, from: From): Promise<void> {
    this.#core.own(session);
    this.#core.recentlyProved(session);
    const name = nameOf(form.name);
    const done = await verifyRegistrationResponse({
      response: form.answer,
      expectedChallenge: (c) => this.#use(c, 'add', session.id),
      expectedOrigin: this.#origin,
      expectedRPID: this.#host,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    }).catch(() => undefined);
    if (!done?.verified) throw new AuthFault('refused', 'That passkey was not accepted. Try again.');
    const { id: credentialId, publicKey, counter, transports = [] } = done.registrationInfo.credential;
    const now = this.#core.o.now();
    await this.#core.people(async (tx) => {
      await this.#held(tx, session.user.id);
      const [still] = await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, session.id));
      if (!still) throw new AuthFault('refused', 'You were signed out. Sign in again.');
      const made = await tx
        .insert(passkeys)
        .values({
          id: newId('passkey'),
          userId: session.user.id,
          credentialId,
          publicKey: Buffer.from(publicKey),
          counter,
          transports,
          name,
          createdAt: now,
        })
        .onConflictDoNothing({ target: passkeys.credentialId })
        .returning({ id: passkeys.id });
      if (!made[0]) throw new AuthFault('refused', 'That passkey is in use already.');
      await this.#core.queue(tx, 'passkey', { userId: session.user.id }, now);
    });
    await this.#core.tell(session.user.id, from, 'passkey.added', 'Added a passkey');
  }

  async remove(session: Session, id: string, from: From): Promise<void> {
    this.#core.own(session);
    const gone = await this.#core.people((tx) =>
      tx
        .delete(passkeys)
        .where(and(eq(passkeys.id, id), eq(passkeys.userId, session.user.id)))
        .returning({ id: passkeys.id }),
    );
    if (gone[0]) await this.#core.tell(session.user.id, from, 'passkey.removed', 'Removed a passkey');
  }

  /** For somebody who is not signed in. It says nothing about who has a passkey, because it does not know who is asking. */
  async beginSignIn(from: From) {
    const now = this.#core.o.now();
    const { lockedUntil } = await this.#core.people((tx) => count(tx, 'passkey', from.address ?? '', ASKING, now));
    if (lockedUntil) throw lockedFor(lockedUntil, now);
    return this.#ask('sign-in', null);
  }

  async signIn(answer: AuthenticationResponseJSON, from: From): Promise<SignedIn> {
    const now = this.#core.o.now();
    await this.#core.addressMay(from, now);
    const known = await this.#check(answer, 'sign-in', null);
    if (!known) {
      await this.#core.slowDown(from, now);
      throw refused();
    }
    const { id, userId } = known;
    await this.#core.mayComeIn(userId, from);
    const { lasts } = await this.#core.limits(userId);
    const signedIn = await this.#core.people(async (tx) => {
      const user = await this.#held(tx, userId);
      const [still] = await tx.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.id, id));
      if (!user || !still) throw refused();
      return this.#core.begin(tx, user, 'full', from, now, { lasts, provedAt: now });
    });
    await this.#core.tell(userId, from, 'signin.ok', 'Signed in with a passkey');
    return signedIn;
  }

  /** The same question for somebody who is signed in, before a risky change (FR-18). */
  async beginAgain(session: Session) {
    this.#core.own(session);
    return this.#ask('again', session.id);
  }
  async again(session: Session, answer: AuthenticationResponseJSON, from: From): Promise<void> {
    this.#core.own(session);
    if ((await this.#check(answer, 'again', session.id))?.userId !== session.user.id) {
      await this.#core.tell(session.user.id, from, 'signin.failed', 'A passkey was refused before a risky change');
      throw new AuthFault('refused', 'That passkey was not accepted. Try again, or use a code.');
    }
    await this.#core.people((tx) => this.#core.proved(tx, session.id));
  }

  async #ask(kind: ChallengeKind, sessionId: string | null) {
    const challenge = await this.#challenge(kind, sessionId);
    return generateAuthenticationOptions({ rpID: this.#host, challenge, userVerification: 'required' });
  }

  /** Held until the end. A directory that gives the account to another address meanwhile ends every way into it. */
  async #held(tx: Tx, userId: string) {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('key share');
    return user;
  }

  /** The passkey, when everything about the answer is right. */
  async #check(answer: AuthenticationResponseJSON, kind: ChallengeKind, sessionId: string | null) {
    const [known] = await this.#core.people((tx) =>
      tx.select().from(passkeys).where(eq(passkeys.credentialId, answer.id)),
    );
    if (!known) return undefined;
    const done = await verifyAuthenticationResponse({
      response: answer,
      expectedChallenge: (c) => this.#use(c, kind, sessionId),
      expectedOrigin: this.#origin,
      expectedRPID: this.#host,
      requireUserVerification: true,
      credential: { id: known.credentialId, publicKey: new Uint8Array(known.publicKey), counter: known.counter },
      // The library throws for whatever is wrong. The reason would only help somebody trying things
    }).catch(() => undefined);
    if (!done?.verified) return undefined;
    await this.#core.people((tx) =>
      tx
        .update(passkeys)
        .set({ usedAt: this.#core.o.now(), counter: done.authenticationInfo.newCounter })
        .where(eq(passkeys.id, known.id)),
    );
    return known;
  }

  async #challenge(kind: ChallengeKind, sessionId: string | null): Promise<Uint8Array<ArrayBuffer>> {
    const secret = newSecret();
    const expiresAt = new Date(this.#core.o.now().getTime() + 5 * MINUTE);
    await this.#core.people((tx) =>
      tx.insert(challenges).values({ hash: fingerprint(secret), kind, sessionId, expiresAt }),
    );
    return new Uint8Array(Buffer.from(secret, 'base64url'));
  }

  /** Taken away as it is looked at, so an answer works once, also when it was wrong. */
  #use(challenge: string, kind: ChallengeKind, sessionId: string | null): Promise<boolean> {
    return this.#core.people(async (tx: Tx) => {
      const gone = await tx
        .delete(challenges)
        .where(
          and(
            eq(challenges.hash, fingerprint(challenge)),
            eq(challenges.kind, kind),
            sql`${challenges.sessionId} is not distinct from ${sessionId}`,
            gt(challenges.expiresAt, this.#core.o.now()),
          ),
        )
        .returning({ hash: challenges.hash });
      return gone.length === 1;
    });
  }
}
