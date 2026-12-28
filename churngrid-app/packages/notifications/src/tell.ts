import { can, NOTICES, type NoticeKind, newId, noticeOf, ROLES } from '@churngrid/contract';
import { and, eq, inArray, isNull, ne, schema, sql, type Tenant, type Tx } from '@churngrid/db';

const { memberships, notifications } = schema;
export type Workspace = Required<Tenant>;
const LASTING = (Object.keys(NOTICES) as NoticeKind[]).filter((k) => NOTICES[k].lasts);
/** An email waits a little, so that several things at once make one, and none is sent about what is read by then. */
const MAIL_AFTER = sql`now() + interval '2 minutes'`;

/**
 * Tells one person, or everybody whose role lets them do something about it. `person` is whoever did it, and does not
 * need telling. In the same transaction as what happened, so either both are kept or neither is.
 */
export async function tell(
  tx: Tx,
  { orgId, workspaceId }: Workspace,
  what: { kind: NoticeKind; ref: string; goal?: string; to?: string | undefined; person?: string },
): Promise<void> {
  const { kind, ref, goal, to, person = null } = what;
  const { needs, group, lasts } = noticeOf(kind);
  const members = await tx
    .select({ userId: memberships.userId, noMail: memberships.noMail })
    .from(memberships)
    .where(
      and(
        eq(memberships.status, 'active'),
        inArray(
          memberships.role,
          ROLES.filter((r) => can(r, needs)),
        ),
        to === undefined ? undefined : eq(memberships.userId, to),
        person === null ? undefined : ne(memberships.userId, person),
      ),
    )
    // Somebody removed at this moment would otherwise undo what happened, and not only this. In the order of everybody
    // else who locks several. Before `over`, because a removal goes from the member to what they were told
    .orderBy(memberships.userId)
    .for('key share');
  const open = await tx
    .select({ userId: notifications.userId })
    .from(notifications)
    .where(
      and(
        eq(notifications.kind, kind),
        eq(notifications.ref, ref),
        goal === undefined ? isNull(notifications.goalId) : eq(notifications.goalId, goal),
        isNull(notifications.overAt),
        lasts ? undefined : isNull(notifications.readAt),
      ),
    );
  const know = new Set(open.map((o) => o.userId));
  const rows = members
    .filter((m) => !know.has(m.userId))
    .map(({ userId, noMail }) => ({
      id: newId('notification'),
      ...{ orgId, workspaceId, userId, kind, ref, person, goalId: goal ?? null },
      mailAt: noMail.includes(group) ? null : MAIL_AFTER,
    }));
  if (rows.length > 0) await tx.insert(notifications).values(rows);
}

/**
 * It is put right, so nobody has to be told any more, and may be told again when it happens again. Without any kinds this
 * is about everything that lasts. Two questions can use one table, so what is over for one may go on for the other.
 */
export async function over(
  tx: Tx,
  what: string | { ref: string; goal: string },
  ...kinds: NoticeKind[]
): Promise<void> {
  const { ref, goal } = typeof what === 'string' ? { ref: what, goal: undefined } : what;
  await tx
    .update(notifications)
    .set({ overAt: sql`now()`, readAt: sql`coalesce(${notifications.readAt}, now())`, mailAt: null })
    .where(
      and(
        eq(notifications.ref, ref),
        goal === undefined ? undefined : eq(notifications.goalId, goal),
        isNull(notifications.overAt),
        inArray(notifications.kind, kinds.length > 0 ? kinds : LASTING),
      ),
    );
}
