import { type Actor, type AuditType, newId, type Role } from '@churngrid/contract';
import { and, type Db, eq, gt, isNull, lt, ne, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import { asPeople, links, mails, sessions, signUps, tries, users } from '@churngrid/db/people';
import { append } from '@churngrid/ledger';
import { checkPassword, hashPassword, passwordFault } from './password.ts';
import { deviceName, fingerprint, looksLikeEmail, newSecret, normalEmail } from './secrets.ts';
import { ADDRESS, count, forget, PERSON } from './tries.ts';

export { breachedList } from './breached.ts';
export { TooBusy } from './password.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const LASTS = { confirm: 24 * HOUR, reset: 30 * MINUTE, password: 15 * MINUTE };

export interface FieldFault {
  field: string;
  message: string;
}
/** Something the person can be told. Its words never say whether an email has an account. */
export class AuthFault extends Error {
  override readonly name = 'AuthFault';
  readonly kind: 'form' | 'refused' | 'locked' | 'link';
  readonly faults: FieldFault[];
  /** Seconds until it is worth trying again. */
  readonly wait: number | undefined;
  constructor(kind: AuthFault['kind'], message: string, more: { faults?: FieldFault[]; wait?: number } = {}) {
    super(message);
    this.kind = kind;
    this.faults = more.faults ?? [];
    this.wait = more.wait;
  }
}

/** Where a request came from. */
export interface From {
  address: string | null;
  agent?: string | undefined;
}
export interface Session {
  id: string;
  strength: 'password' | 'full';
  expiresAt: Date;
  user: { id: string; name: string; email: string };
}
export interface Belongs {
  id: string;
  name: string;
  role: Role;
}
export interface Mail {
  to: string;
  subject: string;
  text: string;
}
export interface AuthOptions {
  db: Db;
  /** Where people open ChurnGrid, such as https://churngrid.example. The only place an email links to (SEC-26). */
  address: string;
  breached: (password: string) => Promise<boolean>;
  now?: () => Date;
  /** Every answer about an account takes at least this long, so that its time says nothing. */
  evenMs?: number;
}

const FORM = 'Check the marked fields.';
const REFUSED = 'The email or password is not right.';
const lockedFor = (until: Date, now: Date) => {
  const wait = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
  const minutes = Math.ceil(wait / 60);
  return new AuthFault('locked', `Too many tries. Wait ${minutes} minute${minutes === 1 ? '' : 's'} and try again.`, {
    wait,
  });
};

export class Auth {
  readonly #o: Required<AuthOptions>;
  constructor(options: AuthOptions) {
    this.#o = { now: () => new Date(), evenMs: 500, ...options, address: options.address.replace(/\/+$/, '') };
  }

  /** Asks for an account. The answer is the same for an email that has one already, and that person is told by email. */
  signUp(form: { organisation: string; name: string; email: string; password: string }, from: From): Promise<void> {
    return this.#evenly(async (now) => {
      const email = normalEmail(form.email);
      const organisation = form.organisation.trim();
      const name = form.name.trim();
      const faults: FieldFault[] = [];
      const need = (ok: boolean, field: string, message: string) => ok || faults.push({ field, message });
      need(organisation.length > 0, 'organisation', 'Enter a name for the organisation.');
      need(organisation.length <= 120, 'organisation', 'Use at most 120 characters.');
      need(name.length > 0, 'name', 'Enter your name.');
      need(name.length <= 120, 'name', 'Use at most 120 characters.');
      need(looksLikeEmail(email), 'email', 'Enter a full email address.');
      const fault = await passwordFault(form.password, email, this.#o.breached);
      if (fault) faults.push({ field: 'password', message: fault });
      if (faults.length) throw new AuthFault('form', FORM, { faults });
      await this.#slowDown(from, now);
      // Worked out in either case, because it takes the longest
      const password = await hashPassword(form.password);
      await this.#people(async (tx) => {
        const [known] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
        const id = newId('signUp');
        const [recent] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(signUps)
          .where(and(eq(signUps.email, email), gt(signUps.createdAt, new Date(now.getTime() - HOUR))));
        if (known) return this.#queue(tx, 'known', { userId: known.id }, now);
        // Nobody can use this form to fill somebody's inbox
        if ((recent?.n ?? 0) >= 3) return;
        await tx.insert(signUps).values({ id, email, name, organisation, password, createdAt: now });
        await this.#queue(tx, 'confirm', { signUpId: id }, now);
      });
    });
  }

  /** The link in the first email. Makes the person and the organisation they own. */
  async confirm(secret: string, from: From): Promise<{ email: string }> {
    const now = this.#o.now();
    const orgId = newId('organisation');
    const userId = newId('user');
    const tenant: Tenant = { orgId, actor: person(userId, from) };
    return this.#o.db.withTenant(tenant, async (tx) => {
      const asked = await asPeople(tx, async () => {
        const link = await this.#useLink(tx, 'confirm', secret, now);
        const [row] = await tx
          .select()
          .from(signUps)
          .where(eq(signUps.id, link.signUpId ?? ''));
        if (!row) throw badLink();
        const made = await tx
          .insert(users)
          .values({ id: userId, email: row.email, name: row.name, password: row.password, passwordAt: now })
          .onConflictDoNothing({ target: users.email })
          .returning({ id: users.id });
        // Asked twice and confirmed twice. The address is theirs, so this gives nothing away
        if (!made[0]) throw new AuthFault('link', 'This address already has an account. Sign in instead.');
        // Any other request for the same address ends here, and its link with it
        await tx.delete(signUps).where(eq(signUps.email, row.email));
        return row;
      });
      await tx.insert(schema.organisations).values({ id: orgId, name: asked.organisation });
      await tx.insert(schema.memberships).values({ orgId, userId, role: 'owner' });
      await append(tx, tenant, { type: 'org.created', text: 'Organisation created' });
      return { email: asked.email };
    });
  }

  /** Right email and password. The session can only reach the second step until that is done (FR-14). */
  signIn(form: { email: string; password: string }, from: From): Promise<{ secret: string; session: Session }> {
    return this.#evenly(async (now) => {
      const email = normalEmail(form.email);
      await this.#addressMay(from, now);
      const { lockedUntil, last } = await this.#people((tx) => count(tx, 'sign-in', email, PERSON, now));
      if (lockedUntil) throw lockedFor(lockedUntil, now);
      const [user] = await this.#people((tx) => tx.select().from(users).where(eq(users.email, email)));
      if (!(await checkPassword(form.password.slice(0, 1000), user?.password))) {
        await this.#slowDown(from, now);
        if (user) {
          await this.#tell(
            user.id,
            from,
            'signin.failed',
            last ? 'Wrong password. Locked for 15 minutes' : 'Wrong password',
          );
          if (last) await this.#people((tx) => this.#queue(tx, 'locked', { userId: user.id }, now));
        }
        if (last) throw lockedFor(new Date(now.getTime() + PERSON.lockFor), now);
        throw new AuthFault('refused', REFUSED);
      }
      if (!user) throw new AuthFault('refused', REFUSED);
      return this.#people(async (tx) => {
        await forget(tx, 'sign-in', email);
        return this.#begin(tx, user, 'password', from, now);
      });
    });
  }

  /** Sends a link to choose a new password. The answer is the same whether or not the address has an account. */
  forgot(form: { email: string }, from: From): Promise<void> {
    return this.#evenly(async (now) => {
      const email = normalEmail(form.email);
      if (!looksLikeEmail(email))
        throw new AuthFault('form', FORM, { faults: [{ field: 'email', message: 'Enter a full email address.' }] });
      await this.#slowDown(from, now);
      await this.#people(async (tx) => {
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
        if (user) await this.#queue(tx, 'reset', { userId: user.id }, now);
      });
    });
  }

  /** The link in that email. Ends every session, because somebody else may know the old password. */
  async reset(secret: string, password: string, from: From): Promise<void> {
    const now = this.#o.now();
    // Looked at first, so that a password that is not good enough does not use the link up
    const user = await this.#people(async (tx) => {
      const [row] = await tx
        .select({ id: users.id, email: users.email })
        .from(links)
        .innerJoin(users, eq(users.id, links.userId))
        .where(stillGood('reset', secret, now));
      return row;
    });
    if (!user) throw badLink();
    const fault = await passwordFault(password, user.email, this.#o.breached);
    if (fault) throw new AuthFault('form', FORM, { faults: [{ field: 'password', message: fault }] });
    const hash = await hashPassword(password);
    await this.#people(async (tx) => {
      await this.#useLink(tx, 'reset', secret, now);
      await tx.update(users).set({ password: hash, passwordAt: now }).where(eq(users.id, user.id));
      await tx.delete(sessions).where(eq(sessions.userId, user.id));
      await tx.delete(links).where(and(eq(links.userId, user.id), isNull(links.usedAt)));
      await forget(tx, 'sign-in', user.email);
      await this.#queue(tx, 'changed', { userId: user.id }, now);
    });
    await this.#tell(user.id, from, 'password.changed', 'Password changed with an emailed link. Every session ended');
  }

  /** Who is asking. Undefined when the session is unknown or over. */
  async session(secret: string): Promise<Session | undefined> {
    const now = this.#o.now();
    return this.#people(async (tx) => {
      const [row] = await tx
        .select({ s: sessions, name: users.name, email: users.email })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.hash, fingerprint(secret)), gt(sessions.expiresAt, now)));
      if (!row) return undefined;
      if (now.getTime() - row.s.seenAt.getTime() > MINUTE)
        await tx.update(sessions).set({ seenAt: now }).where(eq(sessions.id, row.s.id));
      const { id, strength, expiresAt, userId } = row.s;
      return { id, strength, expiresAt, user: { id: userId, name: row.name, email: row.email } };
    });
  }

  async signOut(session: Session, from: From): Promise<void> {
    await this.#people((tx) => tx.delete(sessions).where(eq(sessions.id, session.id)));
    if (session.strength === 'full') await this.#tell(session.user.id, from, 'session.ended', 'Signed out');
  }

  organisationsOf(userId: string): Promise<Belongs[]> {
    return this.#people(async (tx) => {
      const rows = await tx.execute<{ org_id: string; name: string; role: Role; status: string }>(
        sql`select * from churngrid.organisations_of(${userId})`,
      );
      return rows.filter((r) => r.status === 'active').map((r) => ({ id: r.org_id, name: r.name, role: r.role }));
    });
  }

  /** Sends what is waiting. A link is made at the moment of sending, and nothing but its fingerprint is kept. */
  async sendWaiting(send: (mail: Mail) => Promise<void>, signal?: AbortSignal): Promise<number> {
    let sent = 0;
    while (!signal?.aborted) {
      const now = this.#o.now();
      const next = await this.#people(async (tx) => {
        const [mail] = await tx
          .update(mails)
          .set({ leaseUntil: new Date(now.getTime() + 2 * MINUTE), tries: sql`${mails.tries} + 1` })
          .where(
            sql`${mails.id} = (select id from ${mails} m where m.sent_at is null and m.tries < 6
              and m.run_after <= ${now.toISOString()}::timestamptz
              and (m.lease_until is null or m.lease_until < ${now.toISOString()}::timestamptz)
              order by m.run_after limit 1 for update skip locked)`,
          )
          .returning();
        if (!mail) return undefined;
        const [to] = mail.userId
          ? await tx.select({ email: users.email }).from(users).where(eq(users.id, mail.userId))
          : await tx
              .select({ email: signUps.email })
              .from(signUps)
              .where(eq(signUps.id, mail.signUpId ?? ''));
        let secret = '';
        if (mail.kind === 'confirm' || mail.kind === 'reset') {
          secret = newSecret();
          const { userId, signUpId, kind } = mail;
          const expiresAt = new Date(now.getTime() + LASTS[kind]);
          await tx.insert(links).values({ hash: fingerprint(secret), kind, userId, signUpId, expiresAt });
        }
        return { mail, to: to?.email ?? '', secret };
      });
      if (!next) break;
      const set = (values: Partial<typeof mails.$inferInsert>) =>
        this.#people((tx) =>
          tx
            .update(mails)
            .set({ leaseUntil: null, ...values })
            .where(eq(mails.id, next.mail.id)),
        );
      try {
        await send({ to: next.to, ...write(next.mail.kind, this.#o.address, next.secret) });
        await set({ sentAt: now });
        sent++;
      } catch (error) {
        await set({ runAfter: new Date(now.getTime() + 15_000 * 4 ** (next.mail.tries - 1)) });
        throw error;
      }
    }
    return sent;
  }

  /** Removes what has run out. */
  async tidy(): Promise<void> {
    const now = this.#o.now();
    const dayAgo = new Date(now.getTime() - 24 * HOUR);
    await this.#people(async (tx) => {
      await tx.delete(sessions).where(lt(sessions.expiresAt, now));
      await tx.delete(links).where(lt(links.expiresAt, now));
      await tx.delete(signUps).where(lt(signUps.createdAt, new Date(now.getTime() - 48 * HOUR)));
      await tx.delete(mails).where(lt(mails.createdAt, new Date(now.getTime() - 7 * 24 * HOUR)));
      await tx
        .delete(tries)
        .where(and(lt(tries.since, dayAgo), sql`coalesce(${tries.lockedUntil}, ${tries.since}) < now()`));
    });
  }

  #people<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#o.db.withoutTenant((tx) => asPeople(tx, () => work(tx)));
  }

  /** Answers after the same time whatever was found, and whether or not it worked. */
  async #evenly<T>(work: (now: Date) => Promise<T>): Promise<T> {
    const even = new Promise((done) => setTimeout(done, this.#o.evenMs));
    try {
      return await work(this.#o.now());
    } finally {
      await even;
    }
  }

  /** Stops an address that is over its limit, without adding to its count. */
  async #addressMay(from: From, now: Date): Promise<void> {
    if (!from.address) return;
    const key = fingerprint(`address:${from.address}`);
    const [row] = await this.#people((tx) =>
      tx.select({ until: tries.lockedUntil }).from(tries).where(eq(tries.key, key)),
    );
    if (row?.until && row.until > now) throw lockedFor(row.until, now);
  }
  async #slowDown(from: From, now: Date): Promise<void> {
    const { address } = from;
    if (!address) return;
    const { lockedUntil } = await this.#people((tx) => count(tx, 'address', address, ADDRESS, now));
    if (lockedUntil) throw lockedFor(lockedUntil, now);
  }

  async #queue(
    tx: Tx,
    kind: (typeof mails.$inferInsert)['kind'],
    to: { userId: string } | { signUpId: string },
    now: Date,
  ): Promise<void> {
    if ('userId' in to) {
      const [recent] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(mails)
        .where(
          and(eq(mails.userId, to.userId), eq(mails.kind, kind), gt(mails.createdAt, new Date(now.getTime() - HOUR))),
        );
      if ((recent?.n ?? 0) >= 3) return;
    }
    await tx.insert(mails).values({ id: newId('mail'), kind, ...to, createdAt: now, runAfter: now });
  }

  async #useLink(tx: Tx, kind: 'confirm' | 'reset', secret: string, now: Date) {
    const [link] = await tx
      .update(links)
      .set({ usedAt: now })
      .where(stillGood(kind, secret, now))
      .returning();
    if (!link) throw badLink();
    return link;
  }

  async #begin(
    tx: Tx,
    user: { id: string; name: string; email: string },
    strength: Session['strength'],
    from: From,
    now: Date,
  ): Promise<{ secret: string; session: Session }> {
    const secret = newSecret();
    const id = newId('session');
    const expiresAt = new Date(now.getTime() + LASTS.password);
    await tx.insert(sessions).values({
      id,
      hash: fingerprint(secret),
      userId: user.id,
      strength,
      device: deviceName(from.agent),
      address: from.address,
      createdAt: now,
      seenAt: now,
      expiresAt,
    });
    // One half-finished sign-in at a time is enough
    await tx
      .delete(sessions)
      .where(and(eq(sessions.userId, user.id), eq(sessions.strength, 'password'), ne(sessions.id, id)));
    return { secret, session: { id, strength, expiresAt, user: { id: user.id, name: user.name, email: user.email } } };
  }

  /** Writes to the audit trail of every organisation the person belongs to. */
  async #tell(userId: string, from: From, type: AuditType, text: string): Promise<void> {
    for (const { id } of await this.organisationsOf(userId)) {
      const tenant: Tenant = { orgId: id, actor: person(userId, from) };
      await this.#o.db.withTenant(tenant, (tx) => append(tx, tenant, { type, text }));
    }
  }
}

const person = (id: string, from: From): Actor => ({ kind: 'person', id, route: 'Console', address: from.address });
const badLink = () => new AuthFault('link', 'This link has been used or is too old. Ask for a new one.');
const stillGood = (kind: 'confirm' | 'reset', secret: string, now: Date) =>
  and(eq(links.hash, fingerprint(secret)), eq(links.kind, kind), isNull(links.usedAt), gt(links.expiresAt, now));

/** The words of each email. Nothing that somebody typed is in them, so nobody can use ChurnGrid to send a message (SEC-26). */
function write(kind: (typeof mails.$inferSelect)['kind'], address: string, secret: string): Omit<Mail, 'to'> {
  // After a #, a browser keeps the secret to itself and it reaches no server's log
  const link = (page: string) => `${address}/${page}#${secret}`;
  const lines = {
    confirm: {
      subject: 'Confirm your email for ChurnGrid',
      text: [
        'Open this link to finish making your ChurnGrid account:',
        link('confirm'),
        'It works once and lasts 24 hours. If you did not ask for it, ignore this message and nothing will be made.',
      ],
    },
    known: {
      subject: 'You already have a ChurnGrid account',
      text: [
        'Someone asked for a new ChurnGrid account with this address, which already has one.',
        `If it was you, sign in at ${address}/sign-in or choose a new password at ${address}/forgot`,
        'If it was not you, there is nothing to do. They were not told that you have an account.',
      ],
    },
    reset: {
      subject: 'Choose a new ChurnGrid password',
      text: [
        'Someone asked to choose a new password for your ChurnGrid account. Open this link to do it:',
        link('reset'),
        'It works once and lasts 30 minutes. If it was not you, ignore this message and your password stays as it is.',
      ],
    },
    locked: {
      subject: 'Your ChurnGrid account is locked for 15 minutes',
      text: [
        'There were five wrong tries to sign in to your account, so nobody can sign in for 15 minutes.',
        `If it was you, wait and try again, or choose a new password at ${address}/forgot`,
        'If it was not you, your password was not guessed. Consider choosing a new one if you use it anywhere else.',
      ],
    },
    changed: {
      subject: 'Your ChurnGrid password was changed',
      text: [
        'The password of your ChurnGrid account was changed, and you were signed out everywhere.',
        `If it was not you, choose a new password now at ${address}/forgot and tell an owner of your organisation.`,
      ],
    },
  }[kind];
  return { subject: lines.subject, text: `${lines.text.join('\n\n')}\n\nChurnGrid\n` };
}
