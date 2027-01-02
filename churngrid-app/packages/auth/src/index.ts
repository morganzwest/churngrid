import { type MailGroup, newId } from '@churngrid/contract';
import { and, eq, gt, inArray, isNotNull, isNull, lt, or, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import {
  asPeople,
  challenges,
  links,
  mails,
  sessions,
  signUps,
  tries,
  trustedDevices,
  users,
} from '@churngrid/db/people';
import { append } from '@churngrid/ledger';
import { notTaken } from '@churngrid/notifications';
import { Account } from './account.ts';
import { CameBack } from './came-back.ts';
import { Closing } from './closing.ts';
import {
  AuthFault,
  type AuthOptions,
  badLink,
  Core,
  type FieldFault,
  FORM,
  type From,
  HOUR,
  LASTS,
  lockedFor,
  type Mail,
  MINUTE,
  person,
  type Session,
  type SignedIn,
  stillGood,
} from './core.ts';
import { Directory } from './directory.ts';
import { Organisations } from './organisations.ts';
import { Passkeys } from './passkeys.ts';
import { passwordFault } from './password.ts';
import { SecondStep } from './second.ts';
import { deviceName, fingerprint, looksLikeEmail, newSecret, normalEmail } from './secrets.ts';
import { SignOn } from './sign-on.ts';
import { Trail } from './trail.ts';
import { count, forget, PERSON } from './tries.ts';

export { breachedList } from './breached.ts';
export {
  AuthFault,
  type AuthOptions,
  type FieldFault,
  type From,
  LASTS,
  type Mail,
  type Place,
  type Session,
  type SignedIn,
} from './core.ts';
export type { Caller, FoundGroup, FoundUser, GroupRole, Page, Resources } from './directory.ts';
export { GROUP_ROLES } from './directory.ts';
export { TooBusy } from './password.ts';
export { attributeName, GROUP, ScimFault, USER } from './scim.ts';
export type { Outcome, Trip } from './sign-on.ts';

const REFUSED = 'The email or password is not right.';
/** What an organisation and its first Owner need, whoever makes them. */
function start(form: { organisation: string; name: string; email: string }) {
  const made = { organisation: form.organisation.trim(), name: form.name.trim(), email: normalEmail(form.email) };
  const faults: FieldFault[] = [];
  const need = (ok: boolean, field: string, message: string) => ok || faults.push({ field, message });
  need(made.organisation.length > 0, 'organisation', 'Enter a name for the organisation.');
  need(made.organisation.length <= 120, 'organisation', 'Use at most 120 characters.');
  need(made.name.length > 0, 'name', 'Enter your name.');
  need(made.name.length <= 120, 'name', 'Use at most 120 characters.');
  need(looksLikeEmail(made.email), 'email', 'Enter a full email address.');
  return { ...made, faults };
}
export class Auth {
  readonly #core: Core;
  /** Authenticator apps, recovery codes and trusted devices. */
  readonly second: SecondStep;
  readonly passkeys: Passkeys;
  /** Workspaces, teams and invitations. */
  readonly organisations: Organisations;
  /** Deleting a workspace or a whole organisation. */
  readonly closing: Closing;
  /** What a restore has brought back, until an Owner has decided about it. */
  readonly cameBack: CameBack;
  /** What a person sees and can end under Your account. */
  readonly account: Account;
  /** Company sign-on: how an organisation sets it up, and people who come through it. */
  readonly signOn: SignOn;
  readonly directory: Directory;
  readonly trail: Trail;
  constructor(options: AuthOptions) {
    this.#core = new Core(options);
    this.second = new SecondStep(this.#core);
    this.passkeys = new Passkeys(this.#core);
    this.organisations = new Organisations(this.#core);
    this.closing = new Closing(this.#core);
    this.cameBack = new CameBack(this.#core);
    this.account = new Account(this.#core);
    this.signOn = new SignOn(this.#core);
    this.directory = new Directory(this.#core);
    this.trail = new Trail(this.#core, options.anchors);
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

  /** Asks for an account. The answer is the same for an email that has one already, and that person is told by email. */
  signUp(form: { organisation: string; name: string; email: string; password: string }, from: From): Promise<void> {
    return this.#core.evenly(async (now) => {
      const { organisation, name, email, faults } = start(form);
      const fault = await passwordFault(form.password, email, this.#core.o.breached);
      if (fault) faults.push({ field: 'password', message: fault });
      if (faults.length) throw new AuthFault('form', FORM, { faults });
      await this.#core.slowDown(from, now);
      // Worked out in either case, because it takes the longest
      const password = await this.#core.passwords.hash(form.password);
      await this.#core.people(async (tx) => {
        const [known] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
        const id = newId('signUp');
        const [recent] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(signUps)
          .where(and(eq(signUps.email, email), gt(signUps.createdAt, new Date(now.getTime() - HOUR))));
        if (known) return this.#core.queue(tx, 'known', { userId: known.id }, now);
        // Nobody can use this form to fill somebody's inbox
        if ((recent?.n ?? 0) >= 3) return;
        await tx.insert(signUps).values({ id, email, name, organisation, password, createdAt: now });
        await this.#core.queue(tx, 'confirm', { signUpId: id }, now);
      });
    });
  }

  /** The link in the first email. Makes the person and the organisation they own. */
  async confirm(secret: string, from: From): Promise<{ email: string }> {
    const now = this.#core.o.now();
    const orgId = newId('organisation');
    const userId = newId('user');
    const tenant: Tenant = { orgId, actor: person(userId, from) };
    return this.#core.o.db.withTenant(tenant, async (tx) => {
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

  /** Whether nobody has come in yet, as in an installation that was just made. */
  async nobodyYet(): Promise<boolean> {
    const [came] = await this.#core.people((tx) =>
      tx
        .select({ id: users.id })
        .from(users)
        .where(or(isNotNull(users.password), isNotNull(users.seenAt)))
        .limit(1),
    );
    return !came;
  }
  /**
   * The first organisation of an installation, for whoever set it up and may not have email working yet. Gives back the link
   * where its Owner chooses a password. Asked again before anybody has come in, it puts the names right and makes
   * a new link, and the old one ends.
   */
  async firstOwner(form: { organisation: string; name: string; email: string }): Promise<string> {
    const { organisation, name, email, faults } = start(form);
    if (faults.length) throw new AuthFault('form', FORM, { faults });
    if (!(await this.nobodyYet())) throw new AuthFault('refused', 'Somebody has an account here already.');
    const [before] = await this.#core.people((tx) => tx.select({ id: users.id }).from(users));
    const [place] = before ? await this.#core.belongs(before.id) : [];
    const orgId = place?.id ?? newId('organisation');
    const userId = before?.id ?? newId('user');
    const tenant: Tenant = { orgId, actor: { kind: 'system', id: 'first-owner', route: 'Console', address: null } };
    const secret = newSecret();
    const expiresAt = new Date(this.#core.o.now().getTime() + LASTS.confirm);
    await this.#core.o.db.withTenant(tenant, async (tx) => {
      await asPeople(tx, async () => {
        const who = { email, name };
        await tx
          .insert(users)
          .values({ id: userId, ...who })
          .onConflictDoUpdate({ target: users.id, set: who });
        await tx.delete(links).where(eq(links.userId, userId));
        await tx.insert(links).values({ hash: fingerprint(secret), kind: 'reset', userId, expiresAt });
      });
      if (place)
        await tx.update(schema.organisations).set({ name: organisation }).where(eq(schema.organisations.id, orgId));
      else {
        await tx.insert(schema.organisations).values({ id: orgId, name: organisation });
        await tx.insert(schema.memberships).values({ orgId, userId, role: 'owner' });
      }
      const text = place ? 'New link made for the first Owner, before anybody had signed in' : 'Organisation created';
      await append(tx, tenant, { type: 'org.created', text });
    });
    return `${this.#core.o.address}/reset#${secret}`;
  }

  /**
   * Right email and password. The session can only reach the second step until that is done (FR-14).
   * `device` is what a trusted device was given, and stands for the second step while it lasts (FR-16).
   */
  signIn(form: { email: string; password: string }, from: From, device?: string): Promise<SignedIn> {
    return this.#core.evenly(async (now) => {
      const email = normalEmail(form.email);
      await this.#core.addressMay(from, now);
      const { lockedUntil, last } = await this.#core.people((tx) => count(tx, 'sign-in', email, PERSON, now));
      if (lockedUntil) throw lockedFor(lockedUntil, now);
      const [user] = await this.#core.people((tx) => tx.select().from(users).where(eq(users.email, email)));
      if (!(await this.#core.passwords.check(form.password.slice(0, 1000), user?.password))) {
        await this.#core.slowDown(from, now);
        if (user) {
          await this.#core.tell(
            user.id,
            from,
            'signin.failed',
            last ? 'Wrong password. Locked for 15 minutes' : 'Wrong password',
          );
          if (last) await this.#core.people((tx) => this.#core.queue(tx, 'locked', { userId: user.id }, now));
        }
        if (last) throw lockedFor(new Date(now.getTime() + PERSON.lockFor), now);
        throw new AuthFault('refused', REFUSED);
      }
      if (!user) throw new AuthFault('refused', REFUSED);
      await this.#core.people((tx) => forget(tx, 'sign-in', email));
      await this.#core.mayComeIn(user.id, from);
      const trusted = device ? await this.second.trusted(user, device, from, now) : undefined;
      return trusted ?? this.#core.people((tx) => this.#core.begin(tx, user, 'password', from, now));
    });
  }

  /** Sends a link to choose a new password. The answer is the same whether or not the address has an account. */
  forgot(form: { email: string }, from: From): Promise<void> {
    return this.#core.evenly(async (now) => {
      const email = normalEmail(form.email);
      if (!looksLikeEmail(email))
        throw new AuthFault('form', FORM, { faults: [{ field: 'email', message: 'Enter a full email address.' }] });
      await this.#core.slowDown(from, now);
      await this.#core.people(async (tx) => {
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
        if (user) await this.#core.queue(tx, 'reset', { userId: user.id }, now);
      });
    });
  }

  /** The link in that email. Ends every session, because somebody else may know the old password. */
  async reset(secret: string, password: string, from: From): Promise<void> {
    const now = this.#core.o.now();
    // Looked at first, so that a password that is not good enough does not use the link up
    const user = await this.#core.people(async (tx) => {
      const [row] = await tx
        .select({ id: users.id, email: users.email })
        .from(links)
        .innerJoin(users, eq(users.id, links.userId))
        .where(stillGood('reset', secret, now));
      return row;
    });
    if (!user) throw badLink();
    const fault = await passwordFault(password, user.email, this.#core.o.breached);
    if (fault) throw new AuthFault('form', FORM, { faults: [{ field: 'password', message: fault }] });
    const hash = await this.#core.passwords.hash(password);
    await this.#core.people(async (tx) => {
      await this.#useLink(tx, 'reset', secret, now);
      await tx.update(users).set({ password: hash, passwordAt: now }).where(eq(users.id, user.id));
      await tx.delete(sessions).where(eq(sessions.userId, user.id));
      await tx.delete(trustedDevices).where(eq(trustedDevices.userId, user.id));
      await tx.delete(links).where(and(eq(links.userId, user.id), isNull(links.usedAt)));
      await forget(tx, 'sign-in', user.email);
      await this.#core.queue(tx, 'changed', { userId: user.id }, now);
    });
    await this.#core.tell(
      user.id,
      from,
      'password.changed',
      'Password changed with an emailed link. Every session ended',
    );
  }

  /** Throws unless a code or a passkey was given in the last 10 minutes. Every risky change starts with this (FR-18). */
  recentlyProved(session: Session): void {
    this.#core.recentlyProved(session);
  }

  /**
   * Who is asking. Undefined when the session is unknown or over. It belongs to the browser that signed in: in another one
   * somebody has copied it, so it ends for both (T-13).
   */
  async session(secret: string, from: From): Promise<Session | undefined> {
    const now = this.#core.o.now();
    const found = await this.#core.people(async (tx) => {
      const [row] = await tx
        .select({ s: sessions, name: users.name, email: users.email })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.hash, fingerprint(secret)), gt(sessions.expiresAt, now)));
      if (!row) return undefined;
      const copied = row.s.device !== deviceName(from.agent);
      if (copied) {
        // Of many requests at once only one ends it, and writes that down
        const ended = await tx.delete(sessions).where(eq(sessions.id, row.s.id)).returning({ id: sessions.id });
        if (!ended.length) return undefined;
      } else if (now.getTime() - row.s.seenAt.getTime() > MINUTE) {
        await tx.update(sessions).set({ seenAt: now }).where(eq(sessions.id, row.s.id));
        await tx.update(users).set({ seenAt: now }).where(eq(users.id, row.s.userId));
      }
      const { id, strength, expiresAt, provedAt, through, userId } = row.s;
      const user = { id: userId, name: row.name, email: row.email };
      return { copied, session: { id, strength, expiresAt, provedAt, through, user } };
    });
    if (!found?.copied) return found?.session;
    const { user, through } = found.session;
    await this.#core.tell(user.id, from, 'session.ended', 'Ended because another browser used it', through);
    return undefined;
  }

  async signOut(session: Session, from: From): Promise<void> {
    await this.#core.people((tx) => tx.delete(sessions).where(eq(sessions.id, session.id)));
    if (session.strength === 'full')
      await this.#core.tell(session.user.id, from, 'session.ended', 'Signed out', session.through);
  }

  /** Everybody who belongs to this organisation, by name. Whoever is suspended is not active. */
  async everyone(
    tenant: Tenant,
  ): Promise<{ id: string; name: string; email: string; noMail: MailGroup[]; active: boolean }[]> {
    return this.#core.o.db.withTenant(tenant, async (tx) => {
      const members = await tx
        .select({ id: schema.memberships.userId, noMail: schema.memberships.noMail, status: schema.memberships.status })
        .from(schema.memberships);
      const known = new Map(members.map((m) => [m.id, m]));
      const people = await asPeople(tx, () =>
        tx
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(inArray(users.id, [...known.keys()]))
          .orderBy(users.name, users.id),
      );
      return people.map((p) => {
        const { noMail = [], status } = known.get(p.id) ?? {};
        return { ...p, noMail, active: status === 'active' };
      });
    });
  }
  /** Where an active member of this organisation gets email. */
  async reach(tenant: Tenant, userId: string): Promise<{ email: string } | undefined> {
    return this.#core.o.db.withTenant(tenant, async (tx) => {
      const [member] = await tx
        .select({ id: schema.memberships.userId })
        .from(schema.memberships)
        .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.status, 'active')));
      if (!member) return undefined;
      const [user] = await asPeople(tx, () =>
        tx.select({ email: users.email }).from(users).where(eq(users.id, member.id)),
      );
      return user;
    });
  }

  /** Remembers whether the mail server takes this address. */
  async mailed(email: string, taken: boolean): Promise<void> {
    await this.#core.people((tx) =>
      tx
        .update(users)
        .set({ mailRefusedAt: taken ? null : this.#core.o.now() })
        .where(
          and(
            eq(users.email, normalEmail(email)),
            taken ? isNotNull(users.mailRefusedAt) : isNull(users.mailRefusedAt),
          ),
        ),
    );
  }
  /** Whether the last email to this person was refused for good. */
  async mailRefused(userId: string): Promise<boolean> {
    const [user] = await this.#core.people((tx) =>
      tx.select({ at: users.mailRefusedAt }).from(users).where(eq(users.id, userId)),
    );
    return Boolean(user?.at);
  }

  /**
   * Sends what is waiting. A link is made at the moment of sending, and nothing but its fingerprint is kept. Goes on with the
   * next one when the mail server does not take one email. Throws when the server itself is at fault: two in a row could not
   * be handed over, or the last one could not.
   */
  async sendWaiting(send: (mail: Mail) => Promise<void>, signal?: AbortSignal): Promise<number> {
    let sent = 0;
    // Why the last one could not be handed over. That can be because of this one email, and the next one shows it
    let doubt: unknown;
    while (!signal?.aborted) {
      const now = this.#core.o.now();
      const newcomer = sql`m.sign_up_id is not null`;
      const next = await this.#core.people(async (tx) => {
        const [mail] = await tx
          .update(mails)
          .set({ leaseUntil: new Date(now.getTime() + 2 * MINUTE), tries: sql`${mails.tries} + 1` })
          .where(
            sql`${mails.id} = (select id from ${mails} m where m.sent_at is null and m.tries < 6
              and m.run_after <= ${now.toISOString()}::timestamptz
              and (m.lease_until is null or m.lease_until < ${now.toISOString()}::timestamptz)
              -- Somebody with an account or an invitation does not wait for those who have only asked for one. In doubt
              -- about the server it is the turn of whichever has failed least, because that one tells the most
              order by ${doubt ? sql`m.tries, ${newcomer}` : sql`${newcomer}, m.tries`}, m.run_after
              limit 1 for update skip locked)`,
          )
          .returning();
        if (!mail) return undefined;
        const [to] = mail.address
          ? [{ email: mail.address }]
          : mail.userId
            ? await tx.select({ email: users.email }).from(users).where(eq(users.id, mail.userId))
            : await tx
                .select({ email: signUps.email })
                .from(signUps)
                .where(eq(signUps.id, mail.signUpId ?? ''));
        let secret = '';
        if (mail.kind === 'confirm' || mail.kind === 'reset' || mail.kind === 'invite') {
          secret = newSecret();
          const { userId, signUpId, orgId, invitationId, kind } = mail;
          const expiresAt = new Date(now.getTime() + LASTS[kind]);
          await tx
            .insert(links)
            .values({ hash: fingerprint(secret), kind, userId, signUpId, orgId, invitationId, expiresAt });
        }
        return { mail, to: to?.email ?? '', secret };
      });
      if (!next) break;
      const set = (values: Partial<typeof mails.$inferInsert>) =>
        this.#core.people((tx) =>
          tx
            .update(mails)
            .set({ leaseUntil: null, ...values })
            .where(eq(mails.id, next.mail.id)),
        );
      try {
        await send({ to: next.to, ...write(next.mail.kind, this.#core.o.address, next.secret) });
        await set({ sentAt: now });
        sent++;
        doubt = undefined;
      } catch (error) {
        const one = notTaken(error);
        // From now on, because waiting for an answer can take longer than the first of these pauses
        const again = this.#core.o.now().getTime() + 15_000 * 4 ** (next.mail.tries - 1);
        if (one?.forGood) await this.#forget(next.mail);
        else await set({ runAfter: new Date(again) });
        // A server that is away would only fail them all
        if (!one && doubt) throw error;
        // One that refuses an email is there
        doubt = one ? undefined : error;
      }
    }
    // Nothing was left to show that the server is there
    if (doubt) throw doubt;
    return sent;
  }

  /**
   * An email that is refused for good is not tried again, and is as if nobody had asked for it. It counts towards no limit
   * then, so somebody whose mailbox works again can ask for another at once.
   */
  async #forget({ id, signUpId }: typeof mails.$inferSelect): Promise<void> {
    await this.#core.people((tx) =>
      // Its email goes with it
      signUpId ? tx.delete(signUps).where(eq(signUps.id, signUpId)) : tx.delete(mails).where(eq(mails.id, id)),
    );
  }

  /** How many people, addresses or organisations are held back now, after too much that was refused. */
  locked(): Promise<number> {
    return this.#core.people((tx) => tx.$count(tries, gt(tries.lockedUntil, this.#core.o.now())));
  }

  /** Removes what has run out. */
  async tidy(): Promise<void> {
    const now = this.#core.o.now();
    const dayAgo = new Date(now.getTime() - 24 * HOUR);
    await this.#core.people(async (tx) => {
      await tx.delete(sessions).where(lt(sessions.expiresAt, now));
      await tx.delete(links).where(lt(links.expiresAt, now));
      await tx.delete(challenges).where(lt(challenges.expiresAt, now));
      // No organisation may trust a device for longer than 30 days
      await tx.delete(trustedDevices).where(lt(trustedDevices.createdAt, new Date(now.getTime() - 30 * 24 * HOUR)));
      await tx.delete(signUps).where(lt(signUps.createdAt, new Date(now.getTime() - 48 * HOUR)));
      await tx.delete(mails).where(lt(mails.createdAt, new Date(now.getTime() - 7 * 24 * HOUR)));
      await tx
        .delete(tries)
        .where(and(lt(tries.since, dayAgo), sql`coalesce(${tries.lockedUntil}, ${tries.since}) < now()`));
    });
  }
}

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
    invite: {
      subject: 'You are invited to an organisation on ChurnGrid',
      text: [
        'Someone you may work with has invited you to their organisation on ChurnGrid. Open this link to see who and to join:',
        link('invite'),
        'It works once and lasts 7 days. If you were not expecting it, ignore this message and nothing will happen.',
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
        'There were five wrong tries to sign in to your account, so no password is accepted for 15 minutes.',
        `If it was you, wait and try again, or choose a new password at ${address}/forgot`,
        'If it was not you, your password was not guessed. Consider choosing a new one if you use it anywhere else.',
      ],
    },
    codes: {
      subject: 'Someone may know your ChurnGrid password',
      text: [
        'Someone gave the right password for your account, and then five wrong codes. No code is accepted for 15 minutes.',
        'If it was you, wait and use the newest code in your authenticator app, or one of your recovery codes.',
        `If it was not you, they know your password but did not get in. Choose a new one now at ${address}/forgot`,
      ],
    },
    protected: {
      subject: 'Your ChurnGrid account now has a second step',
      text: [
        'An authenticator app was set up for your account. From now on you sign in with your password and a code.',
        `If it was not you, choose a new password now at ${address}/forgot and tell an Owner of your organisation.`,
      ],
    },
    moved: {
      subject: 'Your ChurnGrid codes moved to a new phone',
      text: [
        'A new authenticator app was set up for your account. The old one and every trusted device stopped working.',
        `If it was not you, choose a new password now at ${address}/forgot and tell an Owner of your organisation.`,
      ],
    },
    'new-codes': {
      subject: 'New ChurnGrid recovery codes were made',
      text: [
        'Your account has a new set of recovery codes. The old set stopped working.',
        `If it was not you, choose a new password now at ${address}/forgot and tell an Owner of your organisation.`,
      ],
    },
    passkey: {
      subject: 'A passkey was added to your ChurnGrid account',
      text: [
        'Whoever holds that device can now sign in to your account with it.',
        `If it was not you, remove it now under Your account at ${address}/account and choose a new password.`,
      ],
    },
    recovery: {
      subject: 'A recovery code was used for your ChurnGrid account',
      text: [
        'Someone signed in to your account with your password and one of your recovery codes. That code will not work again.',
        `If it was not you, choose a new password now at ${address}/forgot and tell an Owner of your organisation.`,
      ],
    },
    changed: {
      subject: 'Your ChurnGrid password was changed',
      text: [
        'The password of your ChurnGrid account was changed, and you were signed out everywhere.',
        `If it was not you, choose a new password now at ${address}/forgot and tell an Owner of your organisation.`,
      ],
    },
  }[kind];
  return { subject: lines.subject, text: `${lines.text.join('\n\n')}\n\nChurnGrid\n` };
}
