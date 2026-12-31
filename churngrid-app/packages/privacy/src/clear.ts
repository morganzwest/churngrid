import { and, asc, desc, eq, inArray, isNull, lt, lte, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import { append, beginning, beginsRight, check } from '@churngrid/ledger';
import { over, tell } from '@churngrid/notifications';
import { enqueue, type Handler } from '@churngrid/queue';
import { dayOf } from '@churngrid/recipes';
import { afterRows } from '@churngrid/scores';
import type { Workspace } from '@churngrid/sources';
import { copiesOf, type WithKeeper } from './files.ts';
import { copiesToEnd, daysAgo, type Rules, runsToEnd, STANDARD, trailBefore } from './kept.ts';
import { endCopies, sweep } from './old.ts';

const { datasets, ledgerEntries, modelVersions, privacyRules, recordChanges, recordRequests, runs, singleScores } =
  schema;
/** The queue runs nothing else of the workspace beside it. */
export const CLEAR = 'clear';
/** The hour, in UK time, from which a day's clearing begins. */
const FROM_HOUR = 1;
const SYSTEM = { kind: 'system', id: 'system', route: 'Schedule', address: null } as const;

export async function rulesOf(tx: Tx): Promise<Rules> {
  const [row] = await tx.select().from(privacyRules);
  const { singleDays, runMonths, copyMonths, trailMonths } = row ?? STANDARD;
  return { singleDays, runMonths, copyMonths, trailMonths };
}

/** Every workspace once in a night (FR-151). */
export async function clearDue(o: Pick<WithKeeper, 'db'>, now = new Date()): Promise<void> {
  const hour = Number(now.toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit' }).slice(0, 2));
  if (hour < FROM_HOUR) return;
  const day = dayOf(now);
  const due = await o.db.withoutTenant((tx) =>
    tx.execute<{ org_id: string; workspace_id: string }>(
      sql`select * from churngrid.workspaces_to_clear(${day}::date, 1000)`,
    ),
  );
  for (const { org_id: orgId, workspace_id: workspaceId } of due) {
    const tenant = { orgId, workspaceId, actor: SYSTEM };
    await o.db.withTenant(tenant, (tx) => enqueue(tx, tenant, { kind: CLEAR, requestKey: day }));
  }
}

export const clear = (o: WithKeeper, clock = () => new Date()): Handler => ({
  async run({ tenant, stage }) {
    const now = clock();
    const rules = await o.db.withTenant(tenant, rulesOf);
    await closeOld(o, tenant, now);
    const { count: single } = await o.keeper.withTenant(tenant, (tx) =>
      tx.delete(singleScores).where(lt(singleScores.at, daysAgo(now, rules.singleDays))),
    );
    // A record that never came with a copy, or a change to one whose source is never copied again (FR-151)
    const sent = await stage('sent', async () => {
      const gone = await o.db.withTenant(tenant, (tx) =>
        tx
          .delete(recordChanges)
          .where(lt(recordChanges.at, daysAgo(now, rules.singleDays)))
          .returning({ table: recordChanges.tableId }),
      );
      return { records: gone.length, tables: [...new Set(gone.map((g) => g.table))] };
    });
    const all = await o.db.withTenant(tenant, (tx) =>
      tx.select({ id: runs.id, goalId: runs.goalId, day: runs.day, at: runs.at }).from(runs),
    );
    const old = runsToEnd(all, now, rules);
    for (const { id } of old) {
      // Its row last, because that is what says there is something to remove
      await o.store.removeRun(tenant, id);
      await o.keeper.withTenant(tenant, (tx) => tx.delete(runs).where(eq(runs.id, id)));
    }
    const behind = await o.db.withTenant(tenant, (tx) =>
      tx
        .select({ copies: datasets.copies })
        .from(modelVersions)
        .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
        .where(inArray(modelVersions.stage, ['live', 'waiting'])),
    );
    const copies = copiesToEnd(
      await copiesOf(o.db, tenant),
      behind.flatMap((b) => b.copies),
      now,
      rules,
    );
    await endCopies(
      o,
      tenant,
      copies.map((c) => c.id),
    );
    await sweep(o, tenant);
    const entries = await clearTrail(o, tenant, trailBefore(now, rules), now);
    // The trail of the organisation itself has the standard time, because it belongs to no workspace
    const organisation = { orgId: tenant.orgId, actor: tenant.actor };
    const general = await clearTrail(o, organisation, trailBefore(now, STANDARD), now);
    if (general > 0)
      await o.db.withTenant(organisation, (tx) =>
        append(tx, organisation, {
          type: 'privacy.retention',
          text: `Cleared what is older than its time: ${many(general, 'audit entry', 'audit entries')}`,
        }),
      );
    const gone = { single, sent: sent.records, runs: old.length, copies: copies.length, entries };
    return {
      result: gone,
      save: async (tx) => {
        await remind(tx, tenant, now);
        const { orgId, workspaceId } = tenant;
        const done = dayOf(now);
        await tx
          .insert(privacyRules)
          .values({ orgId, workspaceId, done })
          .onConflictDoUpdate({ target: [privacyRules.orgId, privacyRules.workspaceId], set: { done } });
        if (Object.values(gone).some((n) => n > 0))
          await append(tx, tenant, {
            type: 'privacy.retention',
            text: `Cleared what is older than its time: ${said(gone)}`,
            detail: gone,
          });
        // After the entry, because whoever stops a job takes the trail first as well
        if (sent.records > 0) await afterRows(tx, tenant, sent.tables);
      },
    };
  },
});
const said = (gone: { single: number; sent: number; runs: number; copies: number; entries: number }) =>
  (
    [
      [gone.single, 'single score', 'single scores'],
      [gone.sent, 'record from another system', 'records from other systems'],
      [gone.runs, 'scoring run', 'scoring runs'],
      [gone.copies, 'copy', 'copies'],
      [gone.entries, 'audit entry', 'audit entries'],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, one, more]) => many(n, one, more))
    .join(', ');
export const many = (n: number, one: string, more: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : more}`;

/** Looks that nobody went on with, and copies of everything about a record, are only there for a day. */
async function closeOld(o: WithKeeper, tenant: Workspace, now: Date): Promise<void> {
  const old = and(isNull(recordRequests.number), lt(recordRequests.createdAt, daysAgo(now, 1)));
  const rows = await o.db.withTenant(tenant, (tx) =>
    tx.select({ id: recordRequests.id }).from(recordRequests).where(old),
  );
  for (const { id } of rows) await o.store.remove(tenant, { kind: 'export', request: id });
  await o.db.withTenant(tenant, (tx) => tx.delete(recordRequests).where(old));
}

/** Whoever can put a version live hears of it every day (FR-154). */
async function remind(tx: Tx, tenant: Workspace, now: Date): Promise<void> {
  const late = await tx
    .select({ id: modelVersions.id, goal: modelVersions.goalId })
    .from(modelVersions)
    .where(and(eq(modelVersions.stage, 'live'), lte(modelVersions.replaceBy, now)));
  for (const { id, goal } of late) {
    // Nobody is told twice of the same, so the one of yesterday is over
    await over(tx, id, 'model.overdue');
    await tell(tx, tenant, { kind: 'model.overdue', ref: id, goal });
  }
}

/** Copies of the newest entry are kept outside for so long to compare with, so that one stays (FR-110). */
const COMPARED = 3;
/**
 * The oldest entries go, and a signed note says where the trail begins now (FR-112). Gives how many went. A trail that
 * does not fit is evidence. Nothing of it goes, because the signature would say that all was well.
 */
async function clearTrail(o: WithKeeper, tenant: Tenant, before: Date, now: Date): Promise<number> {
  const last = await o.db.withTenant(tenant, async (tx) => {
    const [oldest] = await tx.select().from(ledgerEntries).orderBy(asc(ledgerEntries.seq)).limit(1);
    if (!oldest || oldest.at >= before) return;
    const [stays] = await tx
      .select()
      .from(ledgerEntries)
      .where(lt(ledgerEntries.at, daysAgo(now, COMPARED)))
      .orderBy(desc(ledgerEntries.seq))
      .limit(1);
    const [last] = await tx
      .select()
      .from(ledgerEntries)
      .where(and(lt(ledgerEntries.at, before), lt(ledgerEntries.seq, stays?.seq ?? 0)))
      .orderBy(desc(ledgerEntries.seq))
      .limit(1);
    if (!last) return;
    const { ok, brokenAt } = await check(tx);
    const begins = await beginsRight(tx, (text, by) => o.vault.isMarked(tx, tenant.orgId, text, by));
    if (!ok || !begins) {
      const why = ok ? 'its beginning was not cut by ChurnGrid' : `entry ${brokenAt} does not fit`;
      await append(tx, tenant, { type: 'audit.checked', text: `The audit trail was not shortened, because ${why}` });
      return;
    }
    const { version, mark } = await o.vault.mark(tx, tenant.orgId, beginning(last.chain, last.seq, last.hash));
    return { seq: last.seq, version, mark };
  });
  if (!last) return 0;
  return o.keeper.withTenant(tenant, async (tx) => {
    const [gone] = await tx.execute<{ n: string }>(
      sql`select churngrid.ledger_clear(${last.seq}, ${last.version}, ${last.mark}) as n`,
    );
    return Number(gone?.n ?? 0);
  });
}
