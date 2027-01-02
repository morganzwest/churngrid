import { can, type NoticeKind, noticeOf, pageAbout } from '@churngrid/contract';
import { and, type Db, eq, inArray, isNotNull, schema, sql, type Tx } from '@churngrid/db';
import { aboutOf } from './about.ts';
import type { Workspace } from './tell.ts';

const { memberships, notifications } = schema;
/** By then it is old news, for instance when the mail server was away or has only just been set up. */
const TOO_OLD = 24 * 60 * 60_000;
/** Things in one email. The console has the rest. */
const IN_ONE = 10;

export interface MailParts {
  db: Db;
  /** Where people open ChurnGrid. The only place an email links to (SEC-26). */
  address: string;
  /** Where an active member of the organisation gets email. Nothing for anybody else. */
  reach: (tenant: Workspace, userId: string) => Promise<{ email: string } | undefined>;
  send: (mail: { to: string; subject: string; text: string }) => Promise<void>;
}

/**
 * The server does not take this one email, because of its `address` or of what is in it. `forGood` when another try would
 * not help. Undefined for a fault of the server itself, or of how it is set up, and for a connection that ended half way.
 * One email can cause the last of these, so only the next one shows whether the server is there.
 */
export function notTaken(error: unknown): { forGood: boolean; address: boolean } | undefined {
  const { code, command, responseCode, rejected } = error as Record<string, unknown>;
  // No address at all to the library that sends, which then asks no server. It names no recipient when the sender is wrong
  if (code === 'EENVELOPE' && command === 'API' && Array.isArray(rejected) && rejected.length > 0)
    return { forGood: true, address: true };
  const forGood = Number(responseCode) >= 500;
  const address = code === 'EENVELOPE' && command === 'RCPT TO';
  // Before the text or after it
  const text = (code === 'EENVELOPE' || code === 'EMESSAGE') && command === 'DATA' && forGood;
  return address || text ? { forGood, address } : undefined;
}

/** Sends every email that is due: one to each person for a workspace, with all that waits for them. */
export async function sendDue(o: MailParts, signal?: AbortSignal): Promise<void> {
  const due = await o.db.withoutTenant((tx) =>
    tx.execute<{ org_id: string; workspace_id: string; user_id: string }>(
      sql`select * from churngrid.notifications_due(100)`,
    ),
  );
  let failed: unknown;
  // The last one could not be handed over. That can be because of this one email, and the next one shows it
  let doubt = false;
  for (const { org_id: orgId, workspace_id: workspaceId, user_id: userId } of due) {
    if (signal?.aborted) break;
    const tenant: Workspace = {
      orgId,
      workspaceId,
      actor: { kind: 'system', id: 'worker', route: 'Schedule', address: null },
    };
    const notes = await o.db.withTenant(tenant, (tx) => claim(tx, userId));
    // Asked at the last moment, because somebody may just have been suspended
    const to = notes.length > 0 ? await o.reach(tenant, userId) : undefined;
    try {
      if (to) {
        await o.send({ to: to.email, ...write(`${o.address}/w/${workspaceId}`, o.address, notes) });
        doubt = false;
      }
    } catch (error) {
      const one = notTaken(error);
      // An address that is refused for good is shown on the page Team, where somebody can do something about it
      if (!(one?.forGood && one.address)) failed ??= error;
      // One email does not keep everybody behind it waiting. A server that is away would only fail them all
      if (!one && doubt) break;
      doubt = !one;
      // Some servers take an address only the second time
      if (!one?.forGood) continue;
    }
    await o.db.withTenant(tenant, (tx) =>
      tx
        .update(notifications)
        .set({ mailAt: null })
        .where(
          inArray(
            notifications.id,
            notes.map((n) => n.id),
          ),
        ),
    );
  }
  // Whoever runs this still hears of it
  if (failed) throw failed;
}

interface Claimed {
  id: string;
  kind: NoticeKind;
  page: string;
}
/** What to write to somebody about. It is tried again later should this not come to its end. */
async function claim(tx: Tx, userId: string): Promise<Claimed[]> {
  const waiting = and(eq(notifications.userId, userId), isNotNull(notifications.mailAt));
  const rows = await tx.select().from(notifications).where(waiting).orderBy(notifications.createdAt).for('update');
  const now = Date.now();
  // Another worker was here first
  if (!rows.some((r) => r.mailAt && r.mailAt.getTime() <= now)) return [];
  const [member] = await tx.select().from(memberships).where(eq(memberships.userId, userId));
  const wanted = rows.filter(({ kind, createdAt }) => {
    const { needs, group } = noticeOf(kind);
    return member && can(member.role, needs) && !member.noMail.includes(group) && now - createdAt.getTime() < TOO_OLD;
  });
  await tx.update(notifications).set({ mailAt: null }).where(waiting);
  if (wanted.length === 0) return [];
  await tx
    .update(notifications)
    .set({
      mailTries: sql`${notifications.mailTries} + 1`,
      mailAt: sql`now() + least(interval '1 minute' * power(4, least(${notifications.mailTries}, 5)), interval '1 hour')`,
    })
    .where(
      inArray(
        notifications.id,
        wanted.map((r) => r.id),
      ),
    );
  const names = await aboutOf(tx, wanted);
  return wanted.map(({ id, kind, ref, goalId }) => {
    const page = noticeOf(kind).page(ref, names.get(ref) ?? '');
    return { id, kind, page: pageAbout(page, goalId) };
  });
}

/** Nothing that somebody typed is in it: no names of sources, workspaces, people or clients. Only where to look. */
function write(at: string, address: string, notes: Claimed[]): { subject: string; text: string } {
  const [first] = notes;
  const parts = notes.slice(0, IN_ONE).map(({ kind, page }) => {
    const [what, more] = noticeOf(kind).email;
    return `${what}. ${more}\n${at}/${page}`;
  });
  if (notes.length > IN_ONE) parts.push(`And ${notes.length - IN_ONE} more in ChurnGrid.`);
  parts.push(
    `The links only work after signing in. To stop or choose these emails, open Your account:\n${address}/account#emails`,
  );
  return {
    subject:
      notes.length === 1 && first
        ? `${noticeOf(first.kind).email[0]} in ChurnGrid`
        : `${notes.length} things need a look in ChurnGrid`,
    text: `${parts.join('\n\n')}\n\nChurnGrid\n`,
  };
}

/** Forgets them after 90 days, over every organisation. */
export const tidy = (db: Db): Promise<void> =>
  db.withoutTenant(async (tx) => void (await tx.execute(sql`select churngrid.notifications_tidy()`)));
