/** What a restore has undone, done once more. Each of these can be asked for twice, and the second time does nothing. */
import { erasureName } from '@churngrid/contract';
import { and, type Db, eq, gt, isNull, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { enqueue } from '@churngrid/queue';
import type { NoteKind } from '@churngrid/storage';
import { z } from 'zod';
import { ERASE } from './erase.ts';

const { apiKeys, cameBack, deletions, goals, invitations, memberships, recordRequests, scimTokens, workspaces } =
  schema;
export const SYSTEM = { kind: 'system', id: 'system', route: 'Schedule', address: null } as const;

/** One thing that happened, as it is written down outside. */
export const Note = z.object({
  id: z.string(),
  org: z.string(),
  workspace: z.string().nullable(),
  kind: z.string(),
  ref: z.string(),
  /** In UTC, with microseconds, so that they sort as text. */
  at: z.string(),
  body: z.record(z.string(), z.unknown()),
});
export type Note = Omit<z.infer<typeof Note>, 'kind'> & { kind: NoteKind };

/** How many of each were done again. */
export interface Undone {
  erasures: number;
  members: number;
  keys: number;
  tokens: number;
  deletions: number;
}
type Parts = { db: Db; keeper: Db };
const AFTER = 'ChurnGrid went back to a backup from before that';

type Found = Pick<typeof cameBack.$inferInsert, 'kind' | 'ref' | 'what' | 'detail'>;
/** For the page where an Owner decides. What stands there already stays as it is. */
export const list = (tx: Tx, { orgId, workspaceId }: Tenant, found: Found) =>
  tx
    .insert(cameBack)
    .values({ orgId, workspaceId: workspaceId ?? null, ...found })
    .onConflictDoNothing();

/** Does it again, and says how it counts. Undefined when there was nothing to do. */
export async function again(o: Parts, note: Note): Promise<keyof Undone | undefined> {
  const organisation: Tenant = { orgId: note.org, actor: SYSTEM };
  const tenant: Tenant = note.workspace ? { ...organisation, workspaceId: note.workspace } : organisation;
  if (note.workspace && !(await isThere(o.db, organisation, note.workspace))) return undefined;
  const did = (kind: keyof Undone) => (yes: boolean) => (yes ? kind : undefined);
  switch (note.kind) {
    case 'erasure':
      return erasure(o.db, tenant as Required<Tenant>, note).then(did('erasures'));
    case 'member-removed':
    case 'member-suspended':
      return member(o.db, organisation, note).then(did('members'));
    case 'key-closed':
      return key(o.db, tenant, note).then(did('keys'));
    case 'token-closed':
      return token(o.db, organisation, note).then(did('tokens'));
    case 'deletion-asked':
    case 'deletion-cancelled':
      return deletion(o.db, tenant, note).then(did('deletions'));
    case 'deletion-begun':
      return removal(o, tenant, note).then(did('deletions'));
    // Somebody was let in, or a key was opened again. The restore has closed it, which an Owner can see and change
    default:
      return undefined;
  }
}

const isThere = (db: Db, organisation: Tenant, id: string) =>
  db.withTenant(
    organisation,
    async (tx) => (await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, id))).length > 0,
  );

const Erasure = z.object({
  goal: z.string(),
  number: z.int().positive(),
  record: z.string(),
  alike: z.array(z.unknown()).nullable(),
  person: z.string(),
  confirmed: z.coerce.date(),
  table: z.string().nullish(),
  column: z.string().nullish(),
});
/** Under the same request and the same name. One that is in the database was confirmed there, and is done or waits. */
const erasure = (db: Db, tenant: Required<Tenant>, { ref, body }: Note) =>
  db.withTenant(tenant, async (tx) => {
    const { goal, number, record, alike, person, confirmed, table, column } = Erasure.parse(body);
    const [is] = await tx.select().from(recordRequests).where(eq(recordRequests.id, ref)).for('update');
    if (is && is.number !== null) return false;
    const [question] = await tx.select({ id: goals.id }).from(goals).where(eq(goals.id, goal));
    if (!question) {
      // It was made after the backup, and nothing else knows in which table the record is
      const same = (alike ?? []).flatMap((a) => {
        const { id, same } = z.object({ id: z.string(), same: z.boolean().nullable() }).parse(a);
        return same && id !== record ? [id] : [];
      });
      const detail = { number, record, same, table: table ?? null, column: column ?? null };
      const [made] = await list(tx, tenant, { kind: 'erasure', ref, what: 'no-question', detail }).returning();
      if (made)
        await append(tx, tenant, {
          type: 'privacy.erased',
          text: `${erasureName(number)} has to be done by hand. ${AFTER}, and its question is not there any more`,
          ref,
        });
      return Boolean(made);
    }
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`erasures ${tenant.workspaceId}`}, 0))`);
    const open = and(
      eq(recordRequests.goalId, goal),
      eq(recordRequests.recordId, record),
      eq(recordRequests.state, 'waiting'),
    );
    // The same record is waiting to be erased under another name
    if (await tx.$count(recordRequests, open)) return false;
    const [other] = await tx
      .select({
        most: sql<number>`coalesce(max(${recordRequests.number}), 0)::integer`,
        taken: sql<boolean>`coalesce(bool_or(${recordRequests.number} = ${number}), false)`,
      })
      .from(recordRequests);
    const jobId = await enqueue(tx, tenant, { kind: ERASE, refs: { request: ref }, mostTries: 5 });
    const now = {
      ...{ state: 'waiting' as const, recordId: record, alike, jobId, confirmedAt: confirmed },
      number: other?.taken ? other.most + 1 : number,
      ...{ found: null, counts: null, problem: null, endedAt: null },
    };
    if (is) await tx.update(recordRequests).set(now).where(eq(recordRequests.id, ref));
    else
      await tx.insert(recordRequests).values({
        ...{ id: ref, orgId: tenant.orgId, workspaceId: tenant.workspaceId, goalId: goal, kind: 'erasure', person },
        ...now,
      });
    // The erasure itself writes the ID into the trail once it is done, as the first time
    await append(tx, tenant, {
      type: 'privacy.erased',
      text: `${erasureName(now.number)} is being done again. ${AFTER}`,
      goal,
      ref,
    });
    return true;
  });

/** Shut out until an Owner says what should be. The last Owner cannot be, and is listed as one who still gets in. */
async function member(db: Db, tenant: Tenant, { kind, ref }: Note): Promise<boolean> {
  const removed = kind === 'member-removed';
  const what = removed ? 'removed' : 'suspended';
  const shut = (suspend: boolean) =>
    db.withTenant(tenant, async (tx) => {
      const [is] = await tx.select().from(memberships).where(eq(memberships.userId, ref)).for('update');
      if (!is || (is.status === 'suspended' && !removed)) return false;
      if (is.status === 'active' && suspend)
        await tx.update(memberships).set({ status: 'suspended' }).where(eq(memberships.userId, ref));
      const [made] = await list(tx, tenant, { kind: 'member', ref, what }).returning();
      if (made)
        await append(tx, tenant, {
          type: 'member.changed',
          text: suspend
            ? `Suspended someone${removed ? ' who had been removed' : ' again'}. ${AFTER}`
            : `Someone who had been ${what} still gets in, because this Owner has to stay. ${AFTER}`,
          ref,
        });
      return Boolean(made);
    });
  try {
    return await shut(true);
  } catch (error) {
    // The database keeps the last Owner, and the one who keeps other access
    const { code } = (error as { cause?: { code?: string } }).cause ?? {};
    if (code !== 'CG001' && code !== 'CG002') throw error;
    return shut(false);
  }
}

/**
 * Ends the link of every open invitation. Somebody may have withdrawn one since, or have joined with it and been removed,
 * and nothing says so. An Owner can send each again.
 */
export const invited = (db: Db, orgId: string): Promise<void> => {
  const tenant: Tenant = { orgId, actor: SYSTEM };
  return db.withTenant(tenant, async (tx) => {
    const ended = await tx
      .update(invitations)
      .set({ expiresAt: sql`now()` })
      .where(gt(invitations.expiresAt, sql`now()`))
      .returning({ id: invitations.id });
    if (!ended.length) return;
    const text = `Ended the links of all open invitations (${ended.length}). Send those again that still count. ${AFTER}`;
    await append(tx, tenant, { type: 'member.changed', text, ref: orgId });
  });
};

const Key = z.object({ revoked: z.boolean(), expires: z.coerce.date() });
const key = (db: Db, tenant: Tenant, { ref, body }: Note) =>
  db.withTenant(tenant, async (tx) => {
    const { revoked, expires } = Key.parse(body);
    const [is] = await tx.select().from(apiKeys).where(eq(apiKeys.id, ref)).for('update');
    if (!is || is.revokedAt || (is.replacedAt && !revoked)) return false;
    await tx
      .update(apiKeys)
      // One that was replaced goes on for a few days, until whoever has it takes the new one
      .set(
        revoked
          ? { revokedAt: sql`now()` }
          : { replacedAt: sql`now()`, expiresAt: new Date(Math.min(expires.getTime(), is.expiresAt.getTime())) },
      )
      .where(eq(apiKeys.id, ref));
    const what = revoked ? 'revoked' : 'replaced';
    await list(tx, tenant, { kind: 'key', ref, what, detail: { expires: is.expiresAt.toISOString() } });
    await append(tx, tenant, { type: 'key.revoked', text: `Closed an API key that had been ${what}. ${AFTER}`, ref });
    return true;
  });

const token = (db: Db, tenant: Tenant, { ref }: Note) =>
  db.withTenant(tenant, async (tx) => {
    const held = await tx
      .update(scimTokens)
      .set({ heldAt: sql`now()` })
      .where(and(eq(scimTokens.id, ref), isNull(scimTokens.heldAt)))
      .returning({ id: scimTokens.id });
    if (!held.length) return false;
    await list(tx, tenant, { kind: 'token', ref, what: 'removed' });
    const text = `Closed a directory token that had been removed. ${AFTER}`;
    await append(tx, tenant, { type: 'scim.changed', text, ref });
    return true;
  });

const Deletion = z.object({
  person: z.string(),
  asked: z.string(),
  due: z.string(),
  since: z.string().nullable(),
});
const whichOf = ({ workspaceId }: Tenant) =>
  workspaceId === undefined ? isNull(deletions.workspaceId) : eq(deletions.workspaceId, workspaceId);
const said = (tx: Tx, tenant: Tenant, text: (it: string) => string) =>
  append(tx, tenant, {
    type: tenant.workspaceId ? 'workspace.changed' : 'org.changed',
    text: `${text(tenant.workspaceId ? 'workspace' : 'organisation')}. ${AFTER}`,
    ref: tenant.workspaceId ?? tenant.orgId,
  });
/** One that was asked for waits again, and one that was cancelled does not. */
const deletion = (db: Db, tenant: Tenant, { kind, body }: Note) =>
  db.withTenant(tenant, async (tx) => {
    const { person, asked } = Deletion.parse(body);
    const [is] = await tx
      .select({ same: sql<boolean>`${deletions.askedAt} = ${asked}::timestamptz`, since: deletions.removingSince })
      .from(deletions)
      .where(whichOf(tenant));
    if (is?.since) return false;
    if (kind === 'deletion-cancelled') {
      if (!is) return false;
      await tx.delete(deletions).where(whichOf(tenant));
      await said(tx, tenant, (it) => `The ${it} is open, because its deletion had been cancelled`);
      return true;
    }
    if (is?.same) return false;
    // Somebody had cancelled that one and asked again
    if (is) await tx.delete(deletions).where(whichOf(tenant));
    // The 30 days begin again. Nobody could have cancelled it while ChurnGrid was away, and too late harms nobody
    await tx.execute(sql`insert into ${deletions} (org_id, workspace_id, person)
      values (${tenant.orgId}, ${tenant.workspaceId ?? null}, ${person})`);
    await said(tx, tenant, (it) => `The ${it} will be deleted in 30 days, as somebody had asked`);
    return true;
  });
/** Its 30 days were over and nobody could cancel it any more, so the removal goes on where it was. */
const removal = ({ keeper }: Parts, tenant: Tenant, { body }: Note) =>
  keeper.withTenant(tenant, async (tx) => {
    const { person, asked, due, since } = Deletion.parse(body);
    const [it] = await tx.execute<{ goes: boolean }>(
      sql`select churngrid.deletion_goes_on(${person}, ${asked}::timestamptz, ${due}::timestamptz, ${since}::timestamptz) as goes`,
    );
    if (!it?.goes) return false;
    await said(tx, tenant, (it) => `The ${it} is being removed for good, as it had been`);
    return true;
  });
