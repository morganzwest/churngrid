import { FIRST_ROLES, type NewAuditEntry, newId, ROLE_NAMES, ROLES, type Role } from '@churngrid/contract';
import { and, asc, eq, inArray, isNotNull, isNull, ne, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import {
  asPeople,
  authenticators,
  links,
  mails,
  passkeys,
  recoveryCodes,
  sessions,
  trustedDevices,
  users,
} from '@churngrid/db/people';
import { append } from '@churngrid/ledger';
import { AuthFault, type Core, codeOf, type From, MINUTE, type Place } from './core.ts';
import {
  type DirectoryGroup,
  type DirectoryUser,
  type Equal,
  type Names,
  patchedGroup,
  patchedUser,
  readFilter,
  readGroup,
  readUser,
  replacedUser,
  ScimFault,
} from './scim.ts';
import { domainOf, fingerprint, isWritten, looksLikeEmail, newSecret, normalEmail } from './secrets.ts';

const { domains, invitations, memberships, organisations, scimGroupMembers, scimGroups, scimTokens } = schema;
type Member = typeof memberships.$inferSelect;
type Group = typeof scimGroups.$inferSelect;
/** What a group can give. Never Owner (FR-26). */
export const GROUP_ROLES = ROLES.filter((role) => role !== 'owner');
export type GroupRole = Exclude<Role, 'owner'>;

/** Who did it, in the audit trail (FR-27). */
export const DIRECTORY = 'directory';
const [MOST_PEOPLE, MOST_GROUPS] = [10_000, 1000];
/** In one answer, whichever groups they are in. A page then holds fewer groups than were asked for. */
const MOST_MEMBERS = 10_000;
/** So that one can be replaced without a gap (FR-25). */
const MOST_TOKENS = 2;
const OWNER =
  'This person is an Owner, whom a directory cannot change. Do it under Team in ChurnGrid, or leave them out of what your directory sends.';
const NOT_MOVED =
  'The address of this person cannot be changed from a directory. Remove them under Team in ChurnGrid. Your directory can then add them with the new address.';
const TAKEN = 'Somebody else has this address already.';
const SAME = 'There is a group with this name, or somebody with this address, already.';

/** An organisation, asked by the holder of a token. A change stops when the token was removed meanwhile. */
export interface Caller extends Tenant {
  token: string;
}

/** As a directory reads them. */
export interface FoundUser extends DirectoryUser {
  id: string;
  /** What the directory calls them, or everybody if it was never told. */
  name: string;
  groups: { id: string; name: string }[];
  createdAt: Date;
  changedAt: Date;
}
export interface FoundGroup {
  id: string;
  displayName: string;
  externalId?: string;
  people: { id: string; name: string }[];
  createdAt: Date;
  changedAt: Date;
}
export interface Page {
  filter?: string | undefined;
  /** The first is 1. */
  start: number;
  count: number;
  /** Set for groups without the people in them, which may be thousands. */
  bare?: boolean;
}

/** What can be done with the people of a directory, and in the same way with its groups. */
export interface Resources<T> {
  list(caller: Caller, page: Page): Promise<{ total: number; found: T[] }>;
  one(caller: Caller, id: string): Promise<T>;
  add(caller: Caller, given: unknown): Promise<T>;
  replace(caller: Caller, id: string, given: unknown): Promise<T>;
  patch(caller: Caller, id: string, given: unknown): Promise<T>;
  remove(caller: Caller, id: string): Promise<void>;
}

/** What has to happen after everything else in a change, in this order: other changes take their locks so too. */
interface After {
  notes: NewAuditEntry[];
  renamed: { id: string; name: string }[];
  signedOut: string[];
}
/** What a change answers, read once all of it is done. */
type Answer<T> = () => Promise<T>;

/** A company's directory (FR-25 to FR-27). It reaches the people whose address is in a proved domain, and nobody else. */
export class Directory {
  readonly #core: Core;
  constructor(core: Core) {
    this.#core = core;
  }

  // ---- For the page in the console

  async read(place: Place) {
    const { address, db } = this.#core.o;
    return db.withTenant(place.tenant, async (tx) => {
      const tokens = await tx.select().from(scimTokens).orderBy(asc(scimTokens.id));
      const groups = await tx
        .select()
        .from(scimGroups)
        .orderBy(asc(sql`lower(${scimGroups.name})`));
      const people = await tx
        .select({ id: scimGroupMembers.groupId, n: sql<number>`count(*)::int` })
        .from(scimGroupMembers)
        .groupBy(scimGroupMembers.groupId);
      const sizes = new Map(people.map((p) => [p.id, p.n]));
      return {
        address: `${address}/scim/v2`,
        tokens: tokens.map(({ id, prefix, createdAt, usedAt }) => ({ id, prefix, createdAt, usedAt })),
        groups: groups.map(({ id, name, role }) => ({ id, name, role, people: sizes.get(id) ?? 0 })),
      };
    });
  }
  /** Shown once. Only its fingerprint is kept (SEC-11). */
  async addToken(place: Place): Promise<{ token: string }> {
    this.#core.recentlyProved(place.session);
    const { orgId } = place.tenant;
    const token = `scim_${newSecret()}`;
    const prefix = token.slice(0, 12);
    await this.#change(place.tenant, async (tx, { notes }) => {
      const others = await tx.$count(scimTokens);
      if (others >= MOST_TOKENS) throw new AuthFault('refused', 'There are two tokens already. Remove one first.');
      const id = newId('directoryToken');
      const createdAt = this.#core.o.now();
      await tx.insert(scimTokens).values({ id, orgId, hash: fingerprint(token), prefix, createdAt });
      notes.push({ type: 'scim.changed', text: `Made the directory token ${prefix}…` });
      // Without a directory, people could change what its groups had given
      if (!others) notes.push(...(await settleAll(tx)));
    });
    return { token };
  }
  async removeToken(place: Place, id: string): Promise<void> {
    await this.#change(place.tenant, async (tx, { notes }) => {
      const [gone] = await tx.delete(scimTokens).where(eq(scimTokens.id, id)).returning();
      if (gone) notes.push({ type: 'scim.changed', text: `Removed the directory token ${gone.prefix}…` });
    });
  }
  /** What the people in a group become (FR-26). It applies at once to those who are in it. */
  async setGroupRole(place: Place, id: string, role: GroupRole | null): Promise<void> {
    this.#core.recentlyProved(place.session);
    await this.#change(place.tenant, async (tx, { notes }) => {
      const [group] = await tx.select().from(scimGroups).where(eq(scimGroups.id, id));
      if (!group) throw new AuthFault('refused', 'Your directory has removed that group.');
      if (group.role === role) return;
      await tx.update(scimGroups).set({ role }).where(eq(scimGroups.id, id));
      const text = role ? `Gave a group the role ${ROLE_NAMES[role]}` : 'A group gives no role any more';
      const detail = { before: group.role, after: role };
      notes.push({ type: 'scim.changed', text, ref: id, detail }, ...(await settle(tx, await membersOf(tx, id))));
    });
  }

  // ---- For the directory itself

  /** Whose directory it is. Undefined for a token that is wrong or was removed. */
  async enter(token: string, from: From): Promise<Caller | undefined> {
    const { db, now } = this.#core.o;
    const hash = fingerprint(token);
    const [found] = await db.withoutTenant((tx) =>
      tx.execute<{ org_id: string; token_id: string }>(
        sql`select org_id, token_id from churngrid.directory_of(${hash})`,
      ),
    );
    if (!found) return undefined;
    const caller: Caller = {
      orgId: found.org_id,
      token: found.token_id,
      actor: { kind: 'system', id: DIRECTORY, route: 'SCIM', address: from.address },
    };
    const usedAt = now();
    const old = new Date(usedAt.getTime() - MINUTE);
    await db.withTenant(caller, (tx) =>
      tx
        .update(scimTokens)
        .set({ usedAt })
        .where(
          and(eq(scimTokens.id, found.token_id), sql`coalesce(${scimTokens.usedAt} < ${old.toISOString()}, true)`),
        ),
    );
    return caller;
  }

  readonly users: Resources<FoundUser> = {
    list: (tenant, page) => this.#listUsers(tenant, page),
    one: (tenant, id) => this.#core.o.db.withTenant(tenant, (tx) => this.#user(tx, id)),
    add: (tenant, given) => this.#addUser(tenant, readUser(given)),
    replace: (tenant, id, given) => this.#changeUser(tenant, id, (now) => replacedUser(now, given)),
    patch: (tenant, id, given) => this.#changeUser(tenant, id, (now) => patchedUser(now, given)),
    remove: (tenant, id) => this.#removeUser(tenant, id),
  };
  readonly groups: Resources<FoundGroup> = {
    list: (tenant, page) => this.#listGroups(tenant, page),
    one: (tenant, id) => this.#core.o.db.withTenant(tenant, (tx) => this.#group(tx, id)),
    add: (tenant, given) => this.#addGroup(tenant, readGroup(given)),
    replace: (tenant, id, given) => this.#changeGroup(tenant, id, () => readGroup(given)),
    patch: (tenant, id, given) => this.#changeGroup(tenant, id, (now) => patchedGroup(now, given)),
    remove: (tenant, id) => this.#removeGroup(tenant, id),
  };

  async #listUsers(tenant: Tenant, page: Page): Promise<{ total: number; found: FoundUser[] }> {
    const wanted =
      page.filter !== undefined
        ? readFilter(page.filter, ['id', 'username', 'externalid', 'emails', 'emails.value'])
        : [];
    return this.#core.o.db.withTenant(tenant, async (tx) => {
      const { total, rows } = await this.#people(tx, wanted, page);
      return { total, found: await this.#found(tx, rows) };
    });
  }
  async #addUser(tenant: Tenant, wanted: DirectoryUser): Promise<FoundUser> {
    const { orgId } = tenant;
    return this.#change(tenant, async (tx, after) => {
      const { notes } = after;
      const email = await this.#address(tx, wanted.userName);
      if ((await tx.$count(memberships)) >= MOST_PEOPLE)
        throw new ScimFault(403, `An organisation has at most ${MOST_PEOPLE} people.`);
      const [waiting] = await tx.select().from(invitations).where(eq(invitations.email, email)).for('update');
      const now = this.#core.o.now();
      const asked = waiting && waiting.expiresAt > now ? waiting : undefined;
      const user = await asPeople(tx, async () => {
        const name = nameIn(wanted.names) ?? asked?.name ?? localPart(email);
        await tx
          .insert(users)
          .values({ id: newId('user'), email, name })
          .onConflictDoNothing({ target: users.email });
        // Held, so that the address stays theirs until they are in the team
        const [row] = await tx.select().from(users).where(eq(users.email, email)).for('key share');
        return row;
      });
      if (!user) throw new Error('The person was not made');
      const [org] = await tx.select().from(organisations);
      if (!org) throw new Error('The organisation is gone');
      // As for signing on (FR-24): the roles that rule over others need somebody in ChurnGrid to give them
      const invited = FIRST_ROLES.find((role) => role === asked?.role);
      const role = invited ?? org.firstRole;
      const [member] = await tx
        .insert(memberships)
        .values({
          orgId,
          userId: user.id,
          role,
          status: wanted.active ? 'active' : 'suspended',
          source: 'scim',
          externalId: wanted.externalId ?? null,
          names: asked && !nameIn(wanted.names) ? { ...wanted.names, displayName: asked.name } : wanted.names,
          createdAt: now,
          changedAt: now,
        })
        .onConflictDoNothing()
        .returning();
      if (!member) throw new ScimFault(409, 'This person is in the team already.', 'uniqueness');
      if (waiting) await tx.delete(invitations).where(eq(invitations.id, waiting.id));
      const lost = asked && !invited ? `. Their invitation as ${ROLE_NAMES[asked.role]} no longer counts` : '';
      const text = `Added someone as ${ROLE_NAMES[role]}${wanted.active ? '' : ', suspended for now'}${lost}`;
      notes.push({ type: 'scim.changed', text, ref: user.id });
      await this.#rename(tx, tenant, after, user.id, wanted.names);
      return () => this.#user(tx, user.id);
    });
  }
  async #removeUser(tenant: Tenant, id: string): Promise<void> {
    await this.#change<void>(tenant, async (tx, { notes, signedOut }) => {
      await this.#member(tx, id);
      await tx.delete(memberships).where(eq(memberships.userId, id));
      // The address may belong to somebody else one day, whom the directory then adds
      await this.#hold(tx, id);
      if (!(await this.#elsewhere(tx, tenant, id))) await this.#close(tx, id);
      notes.push({ type: 'scim.changed', text: 'Removed someone from the team', ref: id });
      signedOut.push(id);
    });
  }
  #changeUser(tenant: Tenant, id: string, change: (now: DirectoryUser) => DirectoryUser): Promise<FoundUser> {
    return this.#change(tenant, async (tx, after) => {
      const { notes, signedOut } = after;
      const member = await this.#member(tx, id);
      const user = await this.#user(tx, id);
      // A part of a name is added to the name it reads, whoever gave them that
      const names = nameIn(user.names) ? user.names : { ...user.names, displayName: user.name };
      const now = { userName: user.userName, active: user.active, names, ...nameless(member.externalId) };
      const next = change(now);
      const email = next.userName === now.userName ? now.userName : await this.#address(tx, next.userName);
      const note = (text: string) => notes.push({ type: 'scim.changed', text, ref: id });
      if (email !== now.userName) {
        await this.#move(tx, tenant, member, email);
        note('Changed the address of someone, and ended every way they had to sign in');
        signedOut.push(id);
      }
      if (next.active !== now.active) {
        note(next.active ? 'Let someone in again' : 'Suspended someone');
        if (!next.active) signedOut.push(id);
      }
      const set = {
        status: next.active ? ('active' as const) : ('suspended' as const),
        externalId: next.externalId ?? null,
        names: isSame(next.names, names) ? user.names : next.names,
      };
      const renamed = !isSame(set.names, user.names) && (await this.#rename(tx, tenant, after, id, set.names));
      const same = set.externalId === member.externalId && isSame(set.names, user.names);
      if (!same && !renamed)
        note(
          isSame(set.names, user.names)
            ? `${set.externalId ? 'Linked someone to' : 'Unlinked someone from'} their entry in the directory`
            : 'Changed what the directory calls someone',
        );
      // A directory sends the same again and again, which is no change
      if (notes.length)
        await tx
          .update(memberships)
          .set({ ...set, changedAt: this.#core.o.now() })
          .where(eq(memberships.userId, id));
      return () => this.#user(tx, id);
    });
  }

  async #listGroups(tenant: Tenant, page: Page): Promise<{ total: number; found: FoundGroup[] }> {
    const wanted =
      page.filter !== undefined
        ? readFilter(page.filter, ['id', 'displayname', 'externalid', 'members', 'members.value'])
        : [];
    return this.#core.o.db.withTenant(tenant, async (tx) => {
      const where = and(...wanted.map((w) => groupWhere(tx, w)));
      const rows = await tx
        .select()
        .from(scimGroups)
        .where(where)
        .orderBy(asc(scimGroups.id))
        .limit(page.count)
        .offset(page.start - 1);
      return { total: await tx.$count(scimGroups, where), found: await this.#withPeople(tx, rows, page.bare) };
    });
  }
  async #addGroup(tenant: Tenant, wanted: DirectoryGroup): Promise<FoundGroup> {
    const id = newId('directoryGroup');
    return this.#change(tenant, async (tx, { notes }) => {
      if ((await tx.$count(scimGroups)) >= MOST_GROUPS)
        throw new ScimFault(403, `An organisation has at most ${MOST_GROUPS} groups.`);
      const now = this.#core.o.now();
      const { displayName: name, externalId = null } = wanted;
      await tx.insert(scimGroups).values({ id, orgId: tenant.orgId, name, externalId, createdAt: now, changedAt: now });
      await this.#fill(tx, tenant, id, [...wanted.members]);
      notes.push({
        type: 'scim.changed',
        text: 'Added a group',
        ref: id,
        detail: { people: wanted.members.size },
      });
      return () => this.#group(tx, id);
    });
  }
  async #removeGroup(tenant: Tenant, id: string): Promise<void> {
    await this.#change<void>(tenant, async (tx, { notes }) => {
      const were = await membersOf(tx, id);
      const [gone] = await tx.delete(scimGroups).where(eq(scimGroups.id, id)).returning();
      if (!gone) throw missing();
      const what = gone.role ? `, which gave the role ${ROLE_NAMES[gone.role]}` : '';
      notes.push({ type: 'scim.changed', text: `Removed a group${what}`, ref: id });
      if (gone.role) notes.push(...(await settle(tx, were)));
    });
  }
  #changeGroup(tenant: Tenant, id: string, change: (now: DirectoryGroup) => DirectoryGroup): Promise<FoundGroup> {
    return this.#change(tenant, async (tx, { notes }) => {
      const [row] = await tx.select().from(scimGroups).where(eq(scimGroups.id, id));
      if (!row) throw missing();
      const members = new Set((await reached(tx, await membersOf(tx, id))).keys());
      const next = change({ displayName: row.name, members, ...nameless(row.externalId) });
      const [come, gone] = [without(next.members, members), without(members, next.members)];
      await this.#fill(tx, tenant, id, come);
      if (gone.length)
        await tx
          .delete(scimGroupMembers)
          .where(and(eq(scimGroupMembers.groupId, id), inArray(scimGroupMembers.userId, gone)));
      const { displayName: name, externalId = null } = next;
      if (name !== row.name) notes.push({ type: 'scim.changed', text: 'Renamed a group', ref: id });
      if (come.length || gone.length) {
        const detail = { added: come.length, removed: gone.length };
        notes.push({ type: 'scim.changed', text: 'Changed who is in a group', ref: id, detail });
        // What the group gives. Without a role it changes nothing
        if (row.role) notes.push(...(await settle(tx, [...come, ...gone])));
      }
      if (externalId !== row.externalId)
        notes.push({ type: 'scim.changed', text: 'Changed what the directory calls a group', ref: id });
      if (notes.length)
        await tx
          .update(scimGroups)
          .set({ name, externalId, changedAt: this.#core.o.now() })
          .where(eq(scimGroups.id, id));
      return () => this.#group(tx, id);
    });
  }

  // ---- Small parts

  /**
   * One change by the directory, or to how it is set up. They take turns within an organisation. Where it tries what no
   * directory may, that is written down too.
   */
  async #change<T = void>(
    tenant: Tenant | Caller,
    work: (tx: Tx, after: After) => Promise<T extends void ? void : Answer<T>>,
  ): Promise<T> {
    try {
      return await this.#core.o.db.withTenant(tenant, async (tx) => {
        await tx.select().from(organisations).for('no key update');
        if ('token' in tenant && !(await tx.$count(scimTokens, eq(scimTokens.id, tenant.token))))
          throw new ScimFault(401, 'The token was removed.');
        const after: After = { notes: [], renamed: [], signedOut: [] };
        const answer = await work(tx, after);
        for (const note of after.notes) await append(tx, tenant, note);
        for (const { id, name } of after.renamed)
          await asPeople(tx, () => tx.update(users).set({ name }).where(eq(users.id, id)));
        for (const id of after.signedOut) {
          // A password opens their other organisations too, and those are not for this directory to close
          const some = (await this.#elsewhere(tx, tenant, id)) ? eq(sessions.through, tenant.orgId) : undefined;
          await asPeople(tx, () => tx.delete(sessions).where(and(eq(sessions.userId, id), some)));
        }
        return (await answer?.()) as T;
      });
    } catch (error) {
      if (error instanceof ScimFault && error.status === 403)
        await this.#core.refused(tenant, 'scim.changed', `Refused: ${error.message}`, error.about);
      if (codeOf(error) === '23505') throw new ScimFault(409, SAME, 'uniqueness');
      throw error;
    }
  }

  /** The members it reaches, oldest first, with what everybody sees of them. */
  async #people(tx: Tx, wanted: Equal[], page: { start: number; count: number }) {
    const byAddress = wanted.filter((w) => w.attribute === 'username' || w.attribute.startsWith('emails'));
    const where = wanted.flatMap(({ attribute, value }) =>
      attribute === 'id'
        ? [eq(memberships.userId, value)]
        : attribute === 'externalid'
          ? [eq(memberships.externalId, value)]
          : [],
    );
    if (byAddress.length) {
      const same = and(...byAddress.map((w) => eq(users.email, normalEmail(w.value))));
      const [user] = await asPeople(tx, () => tx.select({ id: users.id }).from(users).where(same));
      where.push(eq(memberships.userId, user?.id ?? ''));
    }
    const members = new Map(
      (
        await tx
          .select()
          .from(memberships)
          .where(and(...where))
      ).map((m) => [m.userId, m]),
    );
    const there = and(inArray(users.id, [...members.keys()]), await inReach(tx));
    return asPeople(tx, async () => {
      const found = await tx
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(there)
        .orderBy(asc(users.id))
        .limit(page.count)
        .offset(page.start - 1);
      const rows = found.flatMap((user) => {
        const member = members.get(user.id);
        return member ? [{ user, member }] : [];
      });
      return { total: await tx.$count(users, there), rows };
    });
  }
  async #found(
    tx: Tx,
    rows: { user: { id: string; name: string; email: string }; member: Member }[],
  ): Promise<FoundUser[]> {
    const ids = rows.map((r) => r.user.id);
    const groups = await tx
      .select({ user: scimGroupMembers.userId, id: scimGroups.id, name: scimGroups.name })
      .from(scimGroupMembers)
      .innerJoin(scimGroups, eq(scimGroups.id, scimGroupMembers.groupId))
      .where(inArray(scimGroupMembers.userId, ids))
      .orderBy(asc(scimGroups.id));
    return rows.map(({ user, member }) => ({
      id: user.id,
      userName: user.email,
      name: calledIn(member, user),
      active: member.status === 'active',
      names: member.names as Names,
      ...nameless(member.externalId),
      groups: groups.filter((g) => g.user === user.id).map(({ id, name }) => ({ id, name })),
      createdAt: member.createdAt,
      changedAt: member.changedAt,
    }));
  }
  async #user(tx: Tx, id: string): Promise<FoundUser> {
    const { rows } = await this.#people(tx, [{ attribute: 'id', value: id }], { start: 1, count: 1 });
    const [user] = await this.#found(tx, rows);
    if (!user) throw missing();
    return user;
  }
  /** Somebody to change, held until it is done. Nobody can be made an Owner meanwhile. */
  async #member(tx: Tx, id: string): Promise<Member> {
    await this.#user(tx, id);
    const [member] = await tx.select().from(memberships).where(eq(memberships.userId, id)).for('update');
    if (!member) throw missing();
    if (member.role === 'owner') throw new ScimFault(403, OWNER, undefined, id);
    return member;
  }
  /** Has to be an email address in a proved domain, held so that the domain stays until the end. */
  async #address(tx: Tx, userName: string): Promise<string> {
    const email = normalEmail(userName);
    if (!looksLikeEmail(email) || !isWritten(email, userName))
      throw new ScimFault(400, '“userName” has to be the email address that they sign in with.', 'invalidValue');
    const [domain] = await tx
      .select()
      .from(domains)
      .where(and(eq(domains.name, domainOf(email)), isNotNull(domains.provedAt)))
      .for('share');
    if (!domain)
      throw new ScimFault(
        400,
        `${domainOf(email)} is not a domain that this organisation has proved. Prove it in ChurnGrid, under Sign-on and SCIM.`,
        'invalidValue',
      );
    return email;
  }
  /** Whether they belong to another organisation too. What they are called is then not for one of them to say. */
  async #elsewhere(tx: Tx, { orgId }: Tenant, userId: string): Promise<boolean> {
    const all = await asPeople(tx, () =>
      tx.execute<{ org_id: string }>(sql`select org_id from churngrid.organisations_of(${userId})`),
    );
    return all.some((o) => o.org_id !== orgId);
  }
  /** Their account gets this name, unless it is not only for this directory to say. */
  async #rename(tx: Tx, tenant: Tenant, { notes, renamed }: After, id: string, names: Names): Promise<boolean> {
    const name = nameIn(names);
    const [user] = await asPeople(tx, () => tx.select().from(users).where(eq(users.id, id)));
    if (!name || !user || name === user.name || (await this.#elsewhere(tx, tenant, id))) return false;
    notes.push({ type: 'scim.changed', text: 'Changed the name of someone', ref: id });
    renamed.push({ id, name });
    return true;
  }
  /**
   * Whoever has the new address becomes this person. So it is only done where the directory could have given them as
   * much by itself, and nothing that opened the account until now opens it any more. Otherwise a stolen token could hand
   * somebody's role to another, and somebody could wait behind the address of a person who is invited later (T-17).
   */
  async #move(tx: Tx, tenant: Tenant, member: Member, email: string): Promise<void> {
    const { userId, byGroup, role } = member;
    const [org] = await tx.select().from(organisations);
    if (!byGroup && ROLES.indexOf(role) < ROLES.indexOf(org?.firstRole ?? 'viewer'))
      throw new ScimFault(403, NOT_MOVED, undefined, userId);
    await this.#hold(tx, userId);
    const [taken] = await asPeople(tx, () => tx.select().from(users).where(eq(users.email, email)));
    if (taken && (await tx.$count(memberships, eq(memberships.userId, taken.id))))
      throw new ScimFault(409, TAKEN, 'uniqueness');
    // Both say the same, so that the answer does not say which it was
    if (taken || (await this.#elsewhere(tx, tenant, userId))) throw new ScimFault(403, NOT_MOVED, undefined, userId);
    await asPeople(tx, () => tx.update(users).set({ email, mailRefusedAt: null }).where(eq(users.id, userId)));
    await this.#close(tx, userId);
  }
  /** Nobody joins another organisation as this person until the end. */
  async #hold(tx: Tx, userId: string): Promise<void> {
    await asPeople(tx, () => tx.select().from(users).where(eq(users.id, userId)).for('update'));
  }
  /** Ends every way into an account but its address. Whoever has that can ask for a new password. */
  async #close(tx: Tx, userId: string): Promise<void> {
    await asPeople(tx, async () => {
      await tx.update(users).set({ password: null, passwordAt: null }).where(eq(users.id, userId));
      // The sealed keys of the app are worth nothing without it, but nothing is kept that nobody needs
      for (const table of [passkeys, authenticators, recoveryCodes, trustedDevices, links])
        await tx.delete(table).where(eq(table.userId, userId));
      await tx.delete(mails).where(and(eq(mails.userId, userId), isNull(mails.sentAt)));
    });
  }

  async #withPeople(tx: Tx, all: Group[], bare = false): Promise<FoundGroup[]> {
    const { groupId } = scimGroupMembers;
    const ids = inArray(
      groupId,
      all.map((g) => g.id),
    );
    const sizes = await tx
      .select({ groupId, n: sql<number>`count(*)::int` })
      .from(scimGroupMembers)
      .where(ids)
      .groupBy(groupId);
    let left = MOST_MEMBERS;
    const groups = all.filter((g) => {
      left -= bare ? 0 : (sizes.find((s) => s.groupId === g.id)?.n ?? 0);
      return left >= 0;
    });
    const shown = groups.map((g) => g.id);
    const inside = bare ? [] : await tx.select().from(scimGroupMembers).where(inArray(groupId, shown));
    const people = await reached(tx, [...new Set(inside.map((m) => m.userId))]);
    const members = await tx
      .select()
      .from(memberships)
      .where(inArray(memberships.userId, [...people.keys()]));
    const found = new Map(members.map((m) => [m.userId, m]));
    return groups.map((g) => ({
      id: g.id,
      displayName: g.name,
      ...nameless(g.externalId),
      people: inside.flatMap((m) => {
        const [user, member] = [people.get(m.userId), found.get(m.userId)];
        return m.groupId === g.id && user && member ? [{ id: m.userId, name: calledIn(member, user) }] : [];
      }),
      createdAt: g.createdAt,
      changedAt: g.changedAt,
    }));
  }
  async #group(tx: Tx, id: string): Promise<FoundGroup> {
    const rows = await tx.select().from(scimGroups).where(eq(scimGroups.id, id));
    const [group] = await this.#withPeople(tx, rows);
    if (!group) throw missing();
    return group;
  }
  async #fill(tx: Tx, tenant: Tenant, groupId: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const members = await tx
      .select({ id: memberships.userId })
      .from(memberships)
      .where(inArray(memberships.userId, ids));
    const there = await reached(
      tx,
      members.map((m) => m.id),
    );
    const lost = ids.find((id) => !there.has(id));
    if (lost !== undefined)
      throw new ScimFault(
        400,
        `“members” holds the ID “${lost.slice(0, 60)}”, who is not in this team or not in a proved domain. Add them first.`,
        'invalidValue',
      );
    await tx.insert(scimGroupMembers).values(ids.map((userId) => ({ orgId: tenant.orgId, groupId, userId })));
  }
}

const missing = () => new ScimFault(404, 'There is nothing with this ID.');
const nameless = (externalId: string | null) => (externalId === null ? {} : { externalId });
const without = (all: Set<string>, those: Set<string>) => [...all].filter((one) => !those.has(one));
const isSame = (a: Names, b: Names) =>
  (['displayName', 'givenName', 'familyName', 'formatted'] as const).every((part) => a[part] === b[part]);
const localPart = (email: string) => email.slice(0, email.lastIndexOf('@'));
const nameIn = ({ displayName, formatted, givenName = '', familyName = '' }: Names) =>
  (displayName ?? formatted ?? `${givenName} ${familyName}`).trim().slice(0, 120).trim() || undefined;
/** Of somebody it added, a directory is told no name that it did not give. It would learn who has an account elsewhere. */
const calledIn = (member: Member, user: { name: string; email: string }) =>
  nameIn(member.names as Names) ?? (member.source === 'scim' ? localPart(user.email) : user.name);

function groupWhere(tx: Tx, { attribute, value }: Equal) {
  if (attribute === 'id') return eq(scimGroups.id, value);
  if (attribute === 'externalid') return eq(scimGroups.externalId, value);
  if (attribute === 'displayname') return eq(sql`lower(${scimGroups.name})`, sql`lower(${value})`);
  const inside = tx
    .select({ id: scimGroupMembers.groupId })
    .from(scimGroupMembers)
    .where(eq(scimGroupMembers.userId, value));
  return inArray(scimGroups.id, inside);
}
/** Whoever is in this group, or in any. */
const membersOf = async (tx: Tx, groupId?: string) => {
  const { userId } = scimGroupMembers;
  const where = groupId === undefined ? undefined : eq(scimGroupMembers.groupId, groupId);
  return (await tx.selectDistinct({ userId }).from(scimGroupMembers).where(where)).map((m) => m.userId);
};
const inReach = async (tx: Tx) => {
  const proved = await tx.select().from(domains).where(isNotNull(domains.provedAt));
  return inArray(
    sql`split_part(${users.email}, '@', 2)`,
    proved.map((d) => d.name),
  );
};
/** Those of them whose address is in a proved domain. The others are not for a directory to see or to change (FR-25). */
async function reached(tx: Tx, ids: string[]): Promise<Map<string, { name: string; email: string }>> {
  const where = and(inArray(users.id, ids), await inReach(tx));
  const found = await asPeople(tx, () =>
    tx.select({ id: users.id, name: users.name, email: users.email }).from(users).where(where),
  );
  return new Map(found.map(({ id, ...user }) => [id, user]));
}

/**
 * Gives these people the strongest role of their groups (FR-26). Somebody who had a role from a group and is in none
 * any more gets the first role. Owners are left alone. Gives what to write down, once everything is locked.
 */
export async function settle(tx: Tx, people: string[]): Promise<NewAuditEntry[]> {
  const ids = [...(await reached(tx, people)).keys()];
  const [org] = await tx.select().from(organisations);
  if (!ids.length || !org) return [];
  const members = await tx
    .select()
    .from(memberships)
    .where(and(inArray(memberships.userId, ids), ne(memberships.role, 'owner')))
    .orderBy(asc(memberships.userId))
    .for('update');
  const given = await tx
    .select({ id: scimGroupMembers.userId, role: scimGroups.role })
    .from(scimGroupMembers)
    .innerJoin(scimGroups, eq(scimGroups.id, scimGroupMembers.groupId))
    .where(and(inArray(scimGroupMembers.userId, ids), isNotNull(scimGroups.role)));
  const roles = new Map<string, (string | null)[]>();
  for (const { id, role } of given) roles.set(id, [...(roles.get(id) ?? []), role]);
  const notes: NewAuditEntry[] = [];
  for (const { userId, role: before, byGroup: was } of members) {
    const theirs = roles.get(userId) ?? [];
    const strongest = GROUP_ROLES.find((role) => theirs.includes(role));
    const role = strongest ?? (was ? org.firstRole : before);
    const byGroup = strongest !== undefined;
    if (role === before && byGroup === was) continue;
    await tx.update(memberships).set({ role, byGroup }).where(eq(memberships.userId, userId));
    if (role === before) continue;
    const text = `Changed a role from ${ROLE_NAMES[before]} to ${ROLE_NAMES[role]}, by their groups`;
    notes.push({ type: 'scim.changed', text, ref: userId, detail: { before, after: role } });
  }
  return notes;
}
/** After a time in which its groups did not count, because there was no token or a domain was not proved. */
export const settleAll = async (tx: Tx): Promise<NewAuditEntry[]> =>
  (await tx.$count(scimTokens)) ? settle(tx, await membersOf(tx)) : [];
/** Those of them whose role a group decides now. It is not for people to change while a directory is connected. */
export async function ruledByGroups(tx: Tx, members: Pick<Member, 'userId' | 'byGroup'>[]): Promise<Set<string>> {
  const ids = members.filter((m) => m.byGroup).map((m) => m.userId);
  if (!ids.length || !(await tx.$count(scimTokens))) return new Set();
  return new Set((await reached(tx, ids)).keys());
}
