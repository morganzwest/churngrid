import { and, eq, inArray, schema } from '@churngrid/db';
import type { Workspace } from '@churngrid/sources';
import { copiesOf, heldOf, type WithKeeper } from './files.ts';

const { oldCopies, snapshots } = schema;

/**
 * Files of copies that are over go as soon as no later copy uses them. A part that did not change is only written once,
 * so one from years ago can still be the newest there is.
 */
export async function sweep(o: WithKeeper, tenant: Workspace): Promise<void> {
  const old = await o.db.withTenant(tenant, (tx) => tx.select().from(oldCopies));
  if (old.length === 0) return;
  const copies = await copiesOf(o.db, tenant);
  const used = new Set<string>();
  const somewhere = new Set<string>();
  for (const table of new Set(old.flatMap((c) => c.tables)))
    for (const { at, manifest } of await heldOf(o, tenant, copies, table)) {
      used.add(`${at} ${table} list`);
      for (const [i, part] of manifest.parts.entries()) used.add(`${part.snapshot} ${table} ${i}`);
      for (const { snapshot } of [{ snapshot: at }, ...manifest.parts]) somewhere.add(`${snapshot} ${table}`);
    }
  for (const { id, tables } of old) {
    const left: string[] = [];
    for (const table of tables) {
      if (!somewhere.has(`${id} ${table}`)) await o.store.removeCopy(tenant, id, table);
      else {
        left.push(table);
        await o.store.removeUnused(tenant, id, table, (part) => used.has(`${id} ${table} ${part ?? 'list'}`));
      }
    }
    if (left.length < tables.length)
      await o.db.withTenant(tenant, async (tx) => {
        await tx.delete(oldCopies).where(eq(oldCopies.id, id));
        if (left.length > 0)
          await tx.insert(oldCopies).values({ id, orgId: tenant.orgId, workspaceId: tenant.workspaceId, tables: left });
      });
  }
}

/** From now on nobody can choose these copies. Their files go with the next sweep, which is right after. */
export async function endCopies(o: WithKeeper, tenant: Workspace, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const over = (await copiesOf(o.db, tenant)).filter((c) => ids.includes(c.id));
  await o.db.withTenant(tenant, (tx) =>
    tx
      .insert(oldCopies)
      .values(
        over.map((c) => ({
          ...{ id: c.id, orgId: tenant.orgId, workspaceId: tenant.workspaceId },
          tables: Object.keys(c.tables),
        })),
      )
      .onConflictDoNothing(),
  );
  await o.keeper.withTenant(tenant, (tx) => tx.delete(snapshots).where(and(inArray(snapshots.id, ids))));
}
