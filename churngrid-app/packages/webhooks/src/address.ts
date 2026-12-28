import { type Db, eq, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import type { Vault } from '@churngrid/vault';

const { webhooks } = schema;
type Sealed = Pick<typeof webhooks.$inferSelect, 'url' | 'address'>;

export const sealAddress = (vault: Vault, tx: Tx, tenant: Tenant, url: string): Promise<string> =>
  vault.seal(tx, tenant, 'webhook.address', url);

/** Where a webhook is called. One from before addresses were sealed is readable until the worker has been past it. */
export const addressOf = async (vault: Vault, tx: Tx, tenant: Tenant, { url, address }: Sealed): Promise<string> =>
  url ?? (await vault.open(tx, tenant, 'webhook.address', address ?? ''));

/** Seals the addresses that were kept before this was done to every new one, over every organisation. */
export async function sealAddresses({ db, vault }: { db: Db; vault: Vault }): Promise<void> {
  const rows = await db.withoutTenant((tx) =>
    tx.execute<{ org_id: string; workspace_id: string; id: string }>(
      sql`select * from churngrid.webhooks_not_sealed()`,
    ),
  );
  let failed: unknown;
  for (const { org_id: orgId, workspace_id: workspaceId, id } of rows) {
    const tenant: Tenant = {
      orgId,
      workspaceId,
      actor: { kind: 'system', id: 'worker', route: 'Schedule', address: null },
    };
    const sealed = db.withTenant(tenant, async (tx) => {
      const [hook] = await tx.select().from(webhooks).where(eq(webhooks.id, id)).for('no key update');
      if (!hook?.url) return;
      const address = await sealAddress(vault, tx, tenant, hook.url);
      await tx.update(webhooks).set({ url: null, address }).where(eq(webhooks.id, id));
      await append(tx, tenant, { type: 'hook.changed', text: 'Webhook address encrypted', ref: id });
    });
    // One organisation whose key does not open does not leave the others as they are
    await sealed.catch((error) => {
      failed ??= error;
    });
  }
  if (failed) throw failed;
}
