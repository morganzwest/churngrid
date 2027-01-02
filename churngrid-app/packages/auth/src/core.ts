import { type Actor, type AuditType, newId, type Role } from '@churngrid/contract';
import { and, type Db, eq, gt, isNull, ne, sql, type Tenant, type Tx } from '@churngrid/db';
import { asPeople, links, mails, sessions, tries, users } from '@churngrid/db/people';
import { type AnchorStore, append } from '@churngrid/ledger';
import type { Vault } from '@churngrid/vault';
import type { Send } from './oidc.ts';
import { type PasswordCost, Passwords } from './password.ts';
import { deviceName, fingerprint, newSecret } from './secrets.ts';
import { ADDRESS, count } from './tries.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export const LASTS = { confirm: 24 * HOUR, reset: 30 * MINUTE, password: 15 * MINUTE, invite: 7 * 24 * HOUR };
/** How long a code or a passkey stands for risky changes (FR-18). */
const PROOF_LASTS = 10 * MINUTE;
export const FORM = 'Check the marked fields.';
/** How many refusals of one kind an organisation's audit trail lists, so that nobody outside can fill it. */
const REFUSED = { most: 100, within: HOUR, lockFor: HOUR };

export interface FieldFault {
  field: string;
  message: string;
}
/** Something the person can be told. Its words never say whether an email has an account. */
export class AuthFault extends Error {
  override readonly name = 'AuthFault';
  readonly kind: 'form' | 'refused' | 'locked' | 'link' | 'again';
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
  /** When a code or a passkey was last given here. Never, on a trusted device. */
  provedAt: Date | null;
  /** The organisation whose sign-on made it. It opens that one and nothing else. */
  through: string | null;
  user: { id: string; name: string; email: string };
}
/** Somebody in one of their organisations. */
export interface Place {
  tenant: Tenant;
  role: Role;
  session: Session;
  from: From;
}
/** The secret goes to the browser and is kept nowhere else. */
export interface SignedIn {
  secret: string;
  session: Session;
}
export interface Belongs {
  id: string;
  name: string;
  role: Role;
  /** What this organisation allows (FR-16). */
  trustDays: number;
  sessionHours: number;
  /** The provider this person has to come through. It then opens for no other sign-in (FR-23). */
  company: string | null;
  /** ChurnGrid went back to a backup, and does not know yet who was shut out since. */
  held: boolean;
}
export interface Mail {
  to: string;
  subject: string;
  text: string;
}
export interface AuthOptions {
  db: Db;
  /** Seals the key of each authenticator app. */
  vault: Vault;
  /** The way out, on behalf of one organisation: text records in the DNS, and requests to its identity provider. */
  outside: {
    texts(orgId: string, name: string): Promise<string[]>;
    send(orgId: string, ...request: Parameters<Send>): ReturnType<Send>;
  };
  /** Where people open ChurnGrid, such as https://churngrid.example. The only place an email links to (SEC-26). */
  address: string;
  breached: (password: string) => Promise<boolean>;
  /** The copies of the newest fingerprints, outside the database (FR-110). */
  anchors?: AnchorStore;
  now?: () => Date;
  /** Every answer about an account takes at least this long, so that its time says nothing. */
  evenMs?: number;
  /** For tests only. An installation leaves it out and gets the full cost. */
  passwordCost?: PasswordCost;
}

export const lockedFor = (until: Date, now: Date) => {
  const wait = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
  const minutes = Math.ceil(wait / 60);
  return new AuthFault('locked', `Too many tries. Wait ${minutes} minute${minutes === 1 ? '' : 's'} and try again.`, {
    wait,
  });
};

/** Whoever was shut out since can be an Owner again until then, so this is for everybody. */
export const COMPARES =
  'ChurnGrid went back to an earlier backup, and still compares it with what happened since. Nobody can read or change anything until that is done, which takes a few minutes. If it goes on for longer, whoever runs ChurnGrid finds what to do in docs/RUNNING.md, under “After a restore”.';
export const badLink = () => new AuthFault('link', 'This link has been used or is too old. Ask for a new one.');
export const stillGood = (kind: 'confirm' | 'reset' | 'invite', secret: string, now: Date) =>
  and(eq(links.hash, fingerprint(secret)), eq(links.kind, kind), isNull(links.usedAt), gt(links.expiresAt, now));

export const person = (id: string, from: From): Actor => ({
  kind: 'person',
  id,
  route: 'Console',
  address: from.address,
});

/** What the database said was wrong, by its code. */
export const codeOf = (error: unknown): string | undefined => {
  const e = error as { code?: string; cause?: { code?: string } };
  return e.cause?.code ?? e.code;
};

/** What every part of signing in is made of. Not exported from the package. */
export class Core {
  readonly o: Required<Omit<AuthOptions, 'passwordCost' | 'anchors'>>;
  readonly passwords: Passwords;
  constructor(options: AuthOptions) {
    this.passwords = new Passwords(options.passwordCost);
    this.o = { now: () => new Date(), evenMs: 500, ...options, address: options.address.replace(/\/+$/, '') };
  }

  people<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.o.db.withoutTenant((tx) => asPeople(tx, () => work(tx)));
  }

  /** Answers after the same time whatever was found, and whether or not it worked. */
  async evenly<T>(work: (now: Date) => Promise<T>): Promise<T> {
    const even = new Promise((done) => setTimeout(done, this.o.evenMs));
    try {
      return await work(this.o.now());
    } finally {
      await even;
    }
  }

  /** Stops an address that is over its limit, without adding to its count. */
  async addressMay(from: From, now: Date): Promise<void> {
    if (!from.address) return;
    const key = fingerprint(`address:${from.address}`);
    const [row] = await this.people((tx) =>
      tx.select({ until: tries.lockedUntil }).from(tries).where(eq(tries.key, key)),
    );
    if (row?.until && row.until > now) throw lockedFor(row.until, now);
  }
  async slowDown(from: From, now: Date): Promise<void> {
    const { address } = from;
    if (!address) return;
    const { lockedUntil } = await this.people((tx) => count(tx, 'address', address, ADDRESS, now));
    if (lockedUntil) throw lockedFor(lockedUntil, now);
  }

  async queue(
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

  async begin(
    tx: Tx,
    user: { id: string; name: string; email: string },
    strength: Session['strength'],
    from: From,
    now: Date,
    more: { lasts?: number; provedAt?: Date | undefined; through?: string } = {},
  ): Promise<SignedIn> {
    // Somebody whose address has just been changed by a directory is a different person to whoever has the old password
    const { id: userId, email } = user;
    const same = and(eq(users.id, userId), eq(users.email, email));
    const [still] = await tx.select({ id: users.id }).from(users).where(same).for('key share');
    if (!still) throw new AuthFault('refused', 'This account has changed. Sign in again.');
    const secret = newSecret();
    const id = newId('session');
    const provedAt = more.provedAt ?? null;
    const through = more.through ?? null;
    const expiresAt = new Date(now.getTime() + (more.lasts ?? LASTS.password));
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
      provedAt,
      through,
    });
    if (strength === 'full') await tx.update(users).set({ seenAt: now }).where(eq(users.id, user.id));
    // One half-finished sign-in at a time is enough
    await tx
      .delete(sessions)
      .where(and(eq(sessions.userId, user.id), eq(sessions.strength, 'password'), ne(sessions.id, id)));
    return {
      secret,
      session: {
        id,
        strength,
        expiresAt,
        provedAt,
        through,
        user: { id: user.id, name: user.name, email: user.email },
      },
    };
  }

  /** Stops a risky change until a code or a passkey was given in the last 10 minutes (FR-18). */
  recentlyProved(session: Session): void {
    const { provedAt, strength } = session;
    if (strength !== 'full' || !provedAt || this.o.now().getTime() - provedAt.getTime() > PROOF_LASTS)
      throw new AuthFault('again', 'Confirm that it is you before this change.');
  }
  /** Refused after the right password or passkey when every organisation of the person asks for company sign-on. */
  async mayComeIn(userId: string, from: From): Promise<void> {
    const all = await this.belongs(userId);
    const [first] = all;
    if (!first || all.some((o) => !o.company)) return;
    await this.tell(userId, from, 'signin.failed', 'Refused: company sign-on is required');
    throw new AuthFault('refused', `${first.name} asks everyone to use company sign-on. Use that button instead.`);
  }
  async proved(tx: Tx, sessionId: string): Promise<void> {
    await tx.update(sessions).set({ provedAt: this.o.now() }).where(eq(sessions.id, sessionId));
  }

  /** Stops a change to somebody's own account. Whoever runs a company's provider can sign in as anybody there. */
  own(session: Session): void {
    if (session.through)
      throw new AuthFault(
        'refused',
        'You came in through company sign-on. Sign in with your password to change this. If you have none, choose one under Forgotten password.',
      );
  }

  /** Everywhere a person belongs, whether or not this session opens it. */
  belongs(userId: string): Promise<Belongs[]> {
    return this.people(async (tx) => {
      const rows = await tx.execute<{
        org_id: string;
        name: string;
        role: Role;
        status: string;
        trust_days: number;
        session_hours: number;
        company: string | null;
        held: boolean;
      }>(sql`select *, (select churngrid.went_back()) as held from churngrid.organisations_of(${userId})`);
      return rows
        .filter((r) => r.status === 'active')
        .map((r) => ({
          id: r.org_id,
          name: r.name,
          role: r.role,
          trustDays: r.trust_days,
          sessionHours: r.session_hours,
          company: r.company,
          held: r.held,
        }));
    });
  }
  /** What this session opens. */
  async organisationsOf({ user, through }: Pick<Session, 'user' | 'through'>): Promise<Belongs[]> {
    return (await this.belongs(user.id)).filter((o) => (through ? o.id === through : !o.company));
  }

  /** The strictest of what the person's organisations allow. */
  async limits(userId: string, through: string | null = null): Promise<{ trustDays: number; lasts: number }> {
    const all = (await this.belongs(userId)).filter((o) => !through || o.id === through);
    return {
      trustDays: Math.min(30, ...all.map((o) => o.trustDays)),
      lasts: Math.min(24, ...all.map((o) => o.sessionHours)) * HOUR,
    };
  }

  /** Writes down what somebody outside tried and was not allowed, up to a limit. */
  async refused(tenant: Tenant, type: AuditType, what: string, ref?: string): Promise<void> {
    const { lockedUntil, last } = await this.people((tx) =>
      count(tx, `refused ${type}`, tenant.orgId, REFUSED, this.o.now()),
    );
    if (lockedUntil) return;
    const rest = last ? ` That makes ${REFUSED.most} within an hour, and more are not listed for an hour.` : '';
    await this.o.db.withTenant(tenant, (tx) =>
      append(tx, tenant, { type, text: `${what}${rest}`, ...(ref ? { ref } : {}) }),
    );
  }

  /** Writes to the audit trail of every organisation the person belongs to, or of the one a session came through. */
  async tell(userId: string, from: From, type: AuditType, text: string, through: string | null = null): Promise<void> {
    for (const { id } of await this.belongs(userId)) {
      if (through && id !== through) continue;
      const tenant: Tenant = { orgId: id, actor: person(userId, from) };
      await this.o.db.withTenant(tenant, (tx) => append(tx, tenant, { type, text }));
    }
  }
}
