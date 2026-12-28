import { and, eq, isNull, schema, sql } from '@churngrid/db';
import { copyNow, nextDue } from './begin.ts';
import type { Parts, Workspace } from './parts.ts';

const { sources } = schema;

/** Starts every copy whose time has come. One that is still being made is never joined by a second (FR-45). */
export async function syncDue(o: Pick<Parts, 'db'>, signal: AbortSignal): Promise<void> {
  const due = await o.db.withoutTenant((tx) =>
    tx.execute<{ org_id: string; workspace_id: string; id: string }>(sql`select * from churngrid.sources_due(200)`),
  );
  for (const { org_id, workspace_id, id } of due) {
    if (signal.aborted) return;
    const tenant: Workspace = {
      orgId: org_id,
      workspaceId: workspace_id,
      actor: { kind: 'system', id: 'worker', route: 'Schedule', address: null },
    };
    await o.db.withTenant(tenant, async (tx) => {
      const [source] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.id, id), isNull(sources.removedAt), sql`${sources.dueAt} <= now()`))
        .for('update');
      if (!source) return;
      await tx
        .update(sources)
        .set({ dueAt: nextDue(source.every) })
        .where(eq(sources.id, id));
      if (source.status !== 'syncing') await copyNow(tx, tenant, id, { auto: true });
    });
  }
}
