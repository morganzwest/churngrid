import { newId, ROLE_NAMES, type Role } from '@churngrid/contract';
import {
  and,
  asc,
  enterWorkspace,
  eq,
  gt,
  inArray,
  isNotNull,
  ne,
  schema,
  sql,
  type Tenant,
  type Tx,
  wentBack,
} from '@churngrid/db';
import { asPeople, authenticators, links, mails, sessions, users } from '@churngrid/db/people';
import { append } from '@churngrid/ledger';
import { firstQuestion } from '@churngrid/settings';
import {
  AuthFault,
  badLink,
  COMPARES,
  type Core,
  codeOf,
  type FieldFault,
  FORM,
  type From,
  HOUR,
  LASTS,
  type Place,
  person,
  type Session,
  stillGood,
} from './core.ts';
import { ruledByGroups, settle } from './directory.ts';
import { goneAt } from './gone.ts';
import { passwordFault } from './password.ts';
import { domainOf, looksLikeEmail, normalEmail } from './secrets.ts';

const {
  cameBack,
  deletions,
  domains,
  invitations,
  ledgerEntries,
  memberships,
  organisations,
  ssoConnections,
  workspaces,
} = schema;
type Member = typeof memberships.$inferSelect;
/** So that nobody can use ChurnGrid to send a lot of email (SEC-26). */
const INVITATIONS_A_DAY = 100;

const fields = (faults: FieldFault[]) => new AuthFault('form', FORM, { faults });
export const NOT_THROUGH =
  'You came in through company sign-on. Only somebody who signs in with a password or a passkey can change this.';
const BY_GROUP =
  'Your directory gives this person their role. Change their group there, or the role of the group under Sign-on and SCIM.';
const LAST_OWNER = 'An organisation needs at least one Owner. Make someone else an Owner first.';
const KEEPER =
  'This Owner keeps other access while company sign-on is required. Choose another under Sign-on and SCIM first.';

/** The name of the provider, if an organisation asks everybody of this domain to come through it. */
async function requiredOf(tx: Tx, domain: string): Promise<string | undefined> {
  const [row] = await tx
    .select({ name: ssoConnections.name })
    .from(ssoConnections)
    .innerJoin(domains, eq(domains.orgId, ssoConnections.orgId))
    .where(and(ssoConnections.required, isNotNull(domains.provedAt), eq(domains.name, domain)));
  return row?.name;
}

/** One that is being removed is half gone, so nobody opens it any more. */
const stays = sql`not churngrid.removing(${workspaces.orgId}, ${workspaces.id})`;

export class Organisations {
  readonly #core: Core;
  constructor(core: Core) {
    this.#core = core;
  }

  /**
   * Undefined for an organisation the person is not in, exactly as for one that does not exist. Asked at every request.
   * After ChurnGrid went back to a backup nobody gets in until the two were compared, except for what is `early`. Nobody
   * knows yet whether this person was removed since, or which of the records belong to somebody who was erased.
   */
  async enter(session: Session, orgId: string, from: From, early = false): Promise<Place | undefined> {
    const mine = (await this.#core.organisationsOf(session)).find((o) => o.id === orgId);
    if (mine?.held && !early) throw new AuthFault('refused', COMPARES);
    return mine && { tenant: { orgId, actor: person(session.user.id, from) }, role: mine.role, session, from };
  }
  /** The same place, now in one of its workspaces. */
  async open(place: Place, workspaceId: string): Promise<Place | undefined> {
    const [found] = await this.#in(place, (tx) =>
      tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(and(eq(workspaces.id, workspaceId), stays)),
    );
    return found && { ...place, tenant: { ...place.tenant, workspaceId } };
  }
  async denied(place: Place, what: string): Promise<void> {
    await this.#in(place, (tx) => append(tx, place.tenant, { type: 'access.denied', text: `Refused: ${what}` }));
  }

  /** Every organisation of a person, with its workspaces. */
  async list(session: Session, from: From) {
    const { through } = session;
    const mine = (await this.#core.belongs(session.user.id)).filter((o) => !through || o.id === through);
    return Promise.all(
      mine.map(async ({ id, name, role, company, held }) => {
        const closed = { id, name, role, company, held, runs: false, gone: null, back: false, workspaces: [] };
        // Named, because the person belongs there, but closed until they come through its provider
        if (company && !through) return closed;
        const tenant: Tenant = { orgId: id, actor: person(session.user.id, from) };
        return this.#core.o.db.withTenant(tenant, async (tx) => {
          // Whether it looks after the installation that they all share (FR-177)
          const [it] = await tx.execute<{ runs: boolean }>(sql`select churngrid.runs_installation() as runs`);
          const runs = it?.runs === true;
          if (held) return { ...closed, company: null, runs };
          const rows = await tx
            .select({ id: workspaces.id, name: workspaces.name, about: workspaces.about })
            .from(workspaces)
            .where(stays)
            .orderBy(asc(workspaces.name));
          // Closed, and gone on that day unless an Owner cancels (FR-157)
          const going = await tx.select({ of: deletions.workspaceId, gone: goneAt }).from(deletions);
          const gone = (of: string | null) => going.find((g) => g.of === of)?.gone ?? null;
          return {
            ...{ id, name, role, company: null, held, runs, gone: gone(null) },
            // Whether an Owner has to decide about what a restore brought back (issue 3)
            back: role === 'owner' && (await tx.$count(cameBack)) > 0,
            workspaces: rows.map((w) => ({ ...w, gone: gone(w.id) })),
          };
        });
      }),
    );
  }

  async addWorkspace(place: Place, form: { name: string; about: string }): Promise<{ id: string }> {
    const [name, about] = [form.name.trim(), form.about.trim()];
    const faults: FieldFault[] = [];
    if (!name) faults.push({ field: 'name', message: 'Enter a name.' });
    if (name.length > 120) faults.push({ field: 'name', message: 'Use at most 120 characters.' });
    if (about.length > 200) faults.push({ field: 'about', message: 'Use at most 200 characters.' });
    if (faults.length) throw fields(faults);
    const id = newId('workspace');
    return this.#in(place, async (tx) => {
      const made = await tx
        .insert(workspaces)
        .values({ id, orgId: place.tenant.orgId, name, about })
        .onConflictDoNothing()
        .returning({ id: workspaces.id });
      if (!made[0])
        throw fields([{ field: 'name', message: 'This organisation already has a workspace with that name.' }]);
      await append(tx, place.tenant, { type: 'workspace.created', text: 'Workspace created', ref: id });
      await enterWorkspace(tx, id);
      await firstQuestion(tx, { ...place.tenant, workspaceId: id });
      return { id };
    });
  }

  /** Who is in, and who has been asked. */
  async team(place: Place) {
    return this.#in(place, async (tx) => {
      const members = await tx.select().from(memberships);
      const asked = await tx.select().from(invitations).orderBy(asc(invitations.createdAt));
      const ids = members.map((m) => m.userId);
      // The list of members was read under the organisation's own policy. Only those people are looked up
      const people = await asPeople(tx, async () => ({
        users: await tx
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            seenAt: users.seenAt,
            refused: users.mailRefusedAt,
          })
          .from(users)
          .where(inArray(users.id, ids)),
        ready: await tx
          .select({ id: authenticators.userId })
          .from(authenticators)
          .where(and(inArray(authenticators.userId, ids), eq(authenticators.state, 'active'))),
      }));
      const known = new Map(people.users.map((u) => [u.id, u]));
      const ready = new Set(people.ready.map((r) => r.id));
      const [company] = await tx.select({ on: ssoConnections.isOn }).from(ssoConnections);
      const proved = await tx.select({ name: domains.name }).from(domains).where(isNotNull(domains.provedAt));
      const ruled = await ruledByGroups(tx, members);
      const mayCome = (email: string) => Boolean(company?.on) && proved.some((d) => d.name === domainOf(email));
      return {
        members: members
          .flatMap((m) => {
            const user = known.get(m.userId);
            if (!user) return [];
            const { id, name, email, seenAt, refused } = user;
            return [
              {
                id,
                name,
                email,
                mailRefused: refused !== null,
                seenAt,
                role: m.role,
                byGroup: ruled.has(id),
                byDirectory: m.source === 'scim',
                status: m.status,
                company: mayCome(email),
                twoStep: ready.has(id),
              },
            ];
          })
          .sort((a, b) => a.name.localeCompare(b.name, 'en-GB')),
        invitations: asked.map(({ id, name, email, role, expiresAt }) => ({
          id,
          name,
          email,
          role,
          expiresAt,
          expired: expiresAt <= this.#core.o.now(),
        })),
      };
    });
  }

  /** The answer says nothing about whether the address already has an account somewhere else. */
  async invite(place: Place, form: { name: string; email: string; role: Role }): Promise<void> {
    const now = this.#core.o.now();
    const [name, email] = [form.name.trim(), normalEmail(form.email)];
    const faults: FieldFault[] = [];
    if (!name) faults.push({ field: 'name', message: 'Enter their name.' });
    if (name.length > 120) faults.push({ field: 'name', message: 'Use at most 120 characters.' });
    if (!looksLikeEmail(email)) faults.push({ field: 'email', message: 'Enter a full email address.' });
    if (faults.length) throw fields(faults);
    this.#mayHandle(place, form.role);
    // As for changing somebody's role, because it comes to the same
    if (form.role === 'owner' || form.role === 'admin') this.#core.recentlyProved(place.session);
    const id = newId('invitation');
    const { orgId } = place.tenant;
    await this.#in(place, async (tx) => {
      await this.#maySend(tx);
      const ids = (await tx.select({ id: memberships.userId }).from(memberships)).map((m) => m.id);
      const [member] = await asPeople(tx, () =>
        tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.email, email), inArray(users.id, ids))),
      );
      if (member) throw fields([{ field: 'email', message: 'This person is already in the team.' }]);
      const made = await tx
        .insert(invitations)
        .values({
          id,
          orgId,
          email,
          name,
          role: form.role,
          invitedBy: place.session.user.id,
          createdAt: now,
          expiresAt: new Date(now.getTime() + LASTS.invite),
        })
        .onConflictDoNothing()
        .returning({ id: invitations.id });
      if (!made[0])
        throw fields([
          { field: 'email', message: 'This person is already invited. Send the invitation again instead.' },
        ]);
      await this.#sendInvitation(tx, { id, orgId, email }, now);
      const text = `Invited someone as ${ROLE_NAMES[form.role]}`;
      await append(tx, place.tenant, { type: 'member.invited', text, ref: id });
    });
  }

  async inviteAgain(place: Place, id: string): Promise<void> {
    const now = this.#core.o.now();
    await this.#in(place, async (tx) => {
      const row = await this.#invitation(tx, place, id);
      await this.#maySend(tx);
      const [recent] = await asPeople(tx, () =>
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(mails)
          .where(and(eq(mails.invitationId, id), gt(mails.createdAt, new Date(now.getTime() - HOUR)))),
      );
      if ((recent?.n ?? 0) >= 3)
        throw new AuthFault('refused', 'This was sent three times in the last hour. Wait a while.');
      const expiresAt = new Date(now.getTime() + LASTS.invite);
      await tx.update(invitations).set({ expiresAt }).where(eq(invitations.id, id));
      await this.#sendInvitation(tx, row, now);
      await append(tx, place.tenant, { type: 'member.invited', text: 'Sent an invitation again', ref: id });
    });
  }
  async withdraw(place: Place, id: string): Promise<void> {
    await this.#in(place, async (tx) => {
      await this.#invitation(tx, place, id);
      // Its emails and links go with it
      await tx.delete(invitations).where(eq(invitations.id, id));
      await append(tx, place.tenant, { type: 'member.removed', text: 'Withdrew an invitation', ref: id });
    });
  }

  async setRole(place: Place, userId: string, role: Role): Promise<void> {
    this.#core.recentlyProved(place.session);
    await this.#change(place, userId, async (tx, was, member) => {
      this.#mayHandle(place, was, role);
      if (was === role) return false;
      // No directory could let them in again
      if (role === 'owner' && member.status !== 'active')
        throw new AuthFault('refused', 'They are suspended. Let them in again before you make them an Owner.');
      if (role !== 'owner' && (await ruledByGroups(tx, [member])).size) throw new AuthFault('refused', BY_GROUP);
      await tx.update(memberships).set({ role, byGroup: false }).where(eq(memberships.userId, userId));
      const text = `Changed a role from ${ROLE_NAMES[was]} to ${ROLE_NAMES[role]}`;
      const detail = { before: was, after: role };
      await append(tx, place.tenant, { type: 'member.changed', text, ref: userId, detail });
      // Out of reach of the directory as an Owner. From now on their groups count again
      if (was === 'owner') for (const note of await settle(tx, [userId])) await append(tx, place.tenant, note);
      return true;
    });
  }
  async remove(place: Place, userId: string): Promise<void> {
    await this.#change(place, userId, async (tx, was) => {
      this.#mayHandle(place, was);
      await tx.delete(memberships).where(eq(memberships.userId, userId));
      await append(tx, place.tenant, { type: 'member.removed', text: 'Removed someone from the team', ref: userId });
      return true;
    });
  }
  /** Anybody may leave, except the last Owner (FR-10). */
  async leave(place: Place): Promise<void> {
    const { id } = place.session.user;
    await this.#change(place, id, async (tx) => {
      await tx.delete(memberships).where(eq(memberships.userId, id));
      await append(tx, place.tenant, { type: 'member.removed', text: 'Left the organisation', ref: id });
      return true;
    });
  }

  /** What an invitation is for, for whoever holds its link. The link is not used up. */
  async look(secret: string) {
    const now = this.#core.o.now();
    const link = await this.#link(secret, now);
    const seen = await this.#core.o.db.withTenant(this.#outsider(link.orgId), async (tx) => {
      // It may have been withdrawn since, or used by somebody who was removed after that
      if (await wentBack(tx)) throw new AuthFault('refused', COMPARES);
      const [row] = await tx
        .select({
          email: invitations.email,
          name: invitations.name,
          role: invitations.role,
          organisation: organisations.name,
        })
        .from(invitations)
        .innerJoin(organisations, eq(organisations.id, invitations.orgId))
        .where(and(eq(invitations.id, link.invitationId), gt(invitations.expiresAt, now)));
      const [known] = row
        ? await asPeople(tx, () => tx.select({ id: users.id }).from(users).where(eq(users.email, row.email)))
        : [];
      const company = row && (await requiredOf(tx, domainOf(row.email)));
      return row && { ...row, hasAccount: Boolean(known), company: company ?? null };
    });
    if (!seen) throw badLink();
    return seen;
  }

  /** Joins. Somebody without an account makes one here: the link has shown already that the address is theirs (FR-11). */
  async accept(secret: string, form: { name: string; password: string } | undefined, from: From): Promise<void> {
    const now = this.#core.o.now();
    const { hasAccount, email, company } = await this.look(secret);
    const link = await this.#link(secret, now);
    let account: { name: string; password: string | null; passwordAt: Date | null } | undefined;
    if (!hasAccount) {
      const name = form?.name.trim() ?? '';
      const faults: FieldFault[] = [];
      if (!name || name.length > 120)
        faults.push({ field: 'name', message: name ? 'Use at most 120 characters.' : 'Enter your name.' });
      // Where company sign-on is required, a password would open nothing
      const fault = company ? undefined : await passwordFault(form?.password ?? '', email, this.#core.o.breached);
      if (fault) faults.push({ field: 'password', message: fault });
      if (faults.length) throw fields(faults);
      account = company
        ? { name, password: null, passwordAt: null }
        : { name, password: await this.#core.passwords.hash(form?.password ?? ''), passwordAt: now };
    }
    const newcomer = newId('user');
    await this.#core.o.db.withTenant(this.#outsider(link.orgId), async (tx) => {
      const [row] = await tx.select().from(invitations).where(eq(invitations.id, link.invitationId)).for('update');
      if (!row || row.expiresAt <= now) throw badLink();
      const userId = await asPeople(tx, async () => {
        const [used] = await tx
          .update(links)
          .set({ usedAt: now })
          .where(stillGood('invite', secret, now))
          .returning({ hash: links.hash });
        if (!used) throw badLink();
        if (account)
          await tx
            .insert(users)
            .values({ id: newcomer, email: row.email, ...account })
            .onConflictDoNothing({ target: users.email });
        // Held, so that a directory elsewhere cannot give the account another address before they are in the team
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, row.email)).for('key share');
        return user?.id;
      });
      if (!userId) throw badLink();
      await tx.insert(memberships).values({ orgId: row.orgId, userId, role: row.role }).onConflictDoNothing();
      await tx.delete(invitations).where(eq(invitations.id, row.id));
      const actor = person(userId, from);
      const text = `Accepted an invitation as ${ROLE_NAMES[row.role]}`;
      await append(tx, { orgId: row.orgId, actor }, { type: 'member.changed', text, ref: userId });
    });
  }

  #in<T>(place: Place, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#core.o.db.withTenant(place.tenant, work);
  }
  /** Reading before anybody is known. The link has named the organisation. */
  #outsider(orgId: string): Tenant {
    return { orgId, actor: { kind: 'system', id: 'invitation', route: 'Console', address: null } };
  }
  /**
   * Only an Owner makes, changes or removes an Owner (FR-10), and not with only a provider's word for who they are.
   * Whoever has taken a provider over could otherwise make an Owner who no longer needs it (FR-21a).
   */
  #mayHandle(place: Place, ...roles: Role[]): void {
    if (!roles.includes('owner')) return;
    if (place.role !== 'owner') throw new AuthFault('refused', 'Only an Owner can make, change or remove an Owner.');
    if (place.session.through) throw new AuthFault('refused', NOT_THROUGH);
  }
  async #invitation(tx: Tx, place: Place, id: string) {
    const [row] = await tx.select().from(invitations).where(eq(invitations.id, id));
    if (!row) throw new AuthFault('refused', 'That invitation was accepted or withdrawn already.');
    this.#mayHandle(place, row.role);
    return row;
  }
  /** Counted in the audit trail, which stays when an invitation is withdrawn. Otherwise that would start the count again. */
  async #maySend(tx: Tx): Promise<void> {
    const today = and(eq(ledgerEntries.type, 'member.invited'), gt(ledgerEntries.at, sql`now() - interval '24 hours'`));
    if ((await tx.$count(ledgerEntries, today)) >= INVITATIONS_A_DAY)
      throw new AuthFault(
        'refused',
        `At most ${INVITATIONS_A_DAY} invitations can be sent in a day. Try again tomorrow.`,
      );
  }
  async #sendInvitation(tx: Tx, to: { id: string; orgId: string; email: string }, now: Date): Promise<void> {
    await asPeople(tx, async () => {
      await tx.delete(links).where(eq(links.invitationId, to.id));
      await tx.insert(mails).values({
        id: newId('mail'),
        kind: 'invite',
        orgId: to.orgId,
        invitationId: to.id,
        address: to.email,
        createdAt: now,
        runAfter: now,
      });
    });
  }
  async #link(secret: string, now: Date): Promise<{ orgId: string; invitationId: string }> {
    const [row] = await this.#core.people((tx) =>
      tx
        .select()
        .from(links)
        .where(stillGood('invite', secret, now)),
    );
    if (!row?.orgId || !row.invitationId) throw badLink();
    return { orgId: row.orgId, invitationId: row.invitationId };
  }

  /** Changes one member, and ends all their sessions in the same moment (FR-12). The one who asked stays signed in. */
  async #change(
    place: Place,
    userId: string,
    work: (tx: Tx, was: Role, member: Member) => Promise<boolean>,
  ): Promise<void> {
    try {
      await this.#in(place, async (tx) => {
        // As a directory does first, so that one of the two sees what the other has done
        await tx.select().from(organisations).for('no key update');
        const [member] = await tx.select().from(memberships).where(eq(memberships.userId, userId)).for('update');
        if (!member) throw new AuthFault('refused', 'That person is not in the team any more.');
        if (await work(tx, member.role, member))
          await asPeople(tx, () =>
            tx.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, place.session.id))),
          );
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === 'CG001') throw new AuthFault('refused', LAST_OWNER);
      if (code === 'CG002') throw new AuthFault('refused', KEEPER);
      throw error;
    }
  }
}
