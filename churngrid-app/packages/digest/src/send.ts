import { newId, type Question } from '@churngrid/contract';
import { type Db, eq, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { notTaken } from '@churngrid/notifications';
import { goal } from '@churngrid/settings';
import { nextSend } from './clock.ts';
import { type DigestParts, type Workspace, wanted } from './digests.ts';
import { letterOf, recipients, roundOf, together } from './lists.ts';

const { digests, digestSends } = schema;
/** By then the week has moved on, for instance when the mail server was away. */
const TOO_LATE = 24 * 60 * 60_000;

export interface SendParts extends DigestParts {
  send: (mail: { to: string; subject: string; text: string }) => Promise<void>;
}

/** Begins every digest whose time has come, and sends each email that waits. */
export async function sendDigests(o: SendParts, signal?: AbortSignal): Promise<void> {
  const due = await o.db.withoutTenant((tx) =>
    tx.execute<{ org_id: string; workspace_id: string; goal_id: string }>(
      sql`select * from churngrid.digests_due(100)`,
    ),
  );
  let failed: unknown;
  // One that cannot be made does not keep the others waiting
  const tried = async <T>(work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      failed ??= error;
      return;
    }
  };
  for (const d of due) if (!signal?.aborted) await tried(() => begin(o, tenantOf(d), d.goal_id));
  const waiting = await o.db.withoutTenant((tx) =>
    tx.execute<{ org_id: string; workspace_id: string; id: string }>(
      sql`select * from churngrid.digest_sends_due(100)`,
    ),
  );
  // The last one could not be handed over. That can be because of this one email, and the next one shows it
  let doubt = false;
  for (const w of waiting) {
    if (signal?.aborted) break;
    const tenant = tenantOf(w);
    const mail = await tried(() => make(o, tenant, w.id));
    if (!mail) continue;
    const { to, subject, text } = mail;
    let problem: 'refused' | null = null;
    try {
      await o.send({ to, subject, text });
      doubt = false;
    } catch (error) {
      const one = notTaken(error);
      if (!one) failed ??= error;
      // A server that is away would only fail them all. They are tried again later
      if (!one && doubt) break;
      doubt = !one;
      // Some servers take an address only the second time
      if (!one?.forGood) continue;
      problem = 'refused';
    }
    const finish = () => done(o, tenant, mail, problem);
    // It has left, and would go out again if nobody wrote that down
    await tried(() => finish().catch(finish));
  }
  // Whoever runs this still hears of it
  if (failed) throw failed;
}
const tenantOf = (at: { org_id: string; workspace_id: string }): Workspace => ({
  ...{ orgId: at.org_id, workspaceId: at.workspace_id },
  actor: { kind: 'system', id: 'worker', route: 'Schedule', address: null },
});

/** Writes down who gets one this week, and when the next is. Both or neither, so nobody gets two. */
async function begin(o: SendParts, tenant: Workspace, goalId: string): Promise<void> {
  const people = await o.people(tenant);
  const listFor = async (tx: Tx, dueAt: Date, late: boolean) => {
    const round = await roundOf(tx, await goal(tx, goalId), people);
    const { orgId, workspaceId } = tenant;
    const rows = [...recipients(round).values()]
      .filter((r) => wanted(r, round.settings))
      .map(({ person }) => ({
        ...{ id: newId('digestSend'), orgId, workspaceId, goalId, userId: person.id, dueAt },
        ...(late ? { mailAt: null, problem: 'late' as const } : {}),
      }));
    if (rows.length > 0) await tx.insert(digestSends).values(rows).onConflictDoNothing();
    return round.run !== null;
  };
  const late = await o.db.withTenant(tenant, async (tx) => {
    const [digest] = await tx.select().from(digests).where(eq(digests.goalId, goalId)).for('update');
    const now = new Date();
    // Another worker was here first, or it was switched off
    if (!digest?.nextAt || digest.nextAt > now) return;
    const dueAt = digest.nextAt;
    await tx
      .update(digests)
      .set({ nextAt: nextSend(digest, now) })
      .where(eq(digests.goalId, goalId));
    const missed = (why: string) =>
      append(tx, tenant, { type: 'digest.missed', text: `Weekly digest sent to nobody: ${why}`, goal: goalId });
    if (now.getTime() - dueAt.getTime() > TOO_LATE) {
      await missed('it was more than a day late');
      return dueAt;
    }
    if (!(await listFor(tx, dueAt, false))) await missed('nobody is scored yet');
    return;
  });
  // By itself, so that one whose list cannot be made has moved on to the next week all the same
  if (late) await o.db.withTenant(tenant, (tx) => listFor(tx, late, true));
}

interface Made {
  row: Row;
  to: string;
  subject: string;
  text: string;
  listed: number;
  question: Question;
}
type Row = typeof digestSends.$inferSelect;
const kind = ({ test }: Row) => `Weekly digest${test ? ' test' : ''}`;
/** Nothing more is sent to them, and the trail says why. */
async function over(tx: Tx, tenant: Workspace, row: Row, problem: 'late' | 'stopped'): Promise<undefined> {
  await tx.update(digestSends).set({ mailAt: null, testOf: null, problem }).where(eq(digestSends.id, row.id));
  const why = problem === 'late' ? 'it was more than a day late' : 'they should not get it any more';
  await append(tx, tenant, {
    ...{ type: 'digest.missed', text: `${kind(row)} not sent: ${why}`, goal: row.goalId, ref: row.userId },
  });
}
/** Holds one for the next try before anything is made of it. One that cannot be made then keeps nobody behind it waiting. */
const claim = (db: Db, tenant: Workspace, id: string): Promise<Row | undefined> =>
  db.withTenant(tenant, async (tx) => {
    const mine = eq(digestSends.id, id);
    const [row] = await tx.select().from(digestSends).where(mine).for('update');
    const now = Date.now();
    if (!row?.mailAt || row.mailAt.getTime() > now) return;
    if (now - row.dueAt.getTime() > TOO_LATE) return over(tx, tenant, row, 'late');
    await tx
      .update(digestSends)
      .set({
        mailTries: sql`${digestSends.mailTries} + 1`,
        mailAt: sql`now() + least(interval '1 minute' * power(4, least(${digestSends.mailTries}, 5)), interval '1 hour')`,
      })
      .where(mine);
    return row;
  });
/** Everything is looked up again at the last moment, because somebody may just have been suspended or chosen instead. */
async function make(o: SendParts, tenant: Workspace, id: string): Promise<Made | undefined> {
  const row = await claim(o.db, tenant, id);
  if (!row) return;
  const people = await o.people(tenant);
  return o.db.withTenant(tenant, async (tx) => {
    const round = await roundOf(tx, await goal(tx, row.goalId), people);
    const person = people.find((p) => p.id === row.userId && p.active);
    const theirs = recipients(round).get(row.userId);
    const managers = row.test
      ? together(round, row.testOf ?? '')?.managers
      : theirs && round.settings.on && wanted(theirs, round.settings)
        ? theirs.managers
        : undefined;
    if (!person || !managers) return over(tx, tenant, row, 'stopped');
    const letter = await letterOf(tx, round, { to: person.name, managers, address: o.address, test: row.test });
    return { ...letter, to: person.email, row, question: round.goal.question };
  });
}

/** Who got it and how many it listed. What it said is not kept (FR-159). */
async function done(o: SendParts, tenant: Workspace, { row, listed }: Made, problem: 'refused' | null): Promise<void> {
  await o.db.withTenant(tenant, async (tx) => {
    await tx
      .update(digestSends)
      .set({ mailAt: null, testOf: null, problem, ...(problem ? {} : { sentAt: new Date(), records: listed }) })
      .where(eq(digestSends.id, row.id));
    await append(tx, tenant, {
      type: 'digest.sent',
      text: `${kind(row)} ${
        problem ? 'not taken by the mail server' : `sent, with ${listed} ${listed === 1 ? 'record' : 'records'}`
      }`,
      ...{ goal: row.goalId, ref: row.userId, detail: { records: listed } },
    });
  });
}

/** Forgets after 90 days what was sent. The audit trail keeps it longer. */
export const tidyDigests = (db: Db): Promise<void> =>
  db.withoutTenant(async (tx) => void (await tx.execute(sql`select churngrid.digest_sends_tidy()`)));
