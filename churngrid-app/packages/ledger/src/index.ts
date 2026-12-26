import { type AuditType, NewAuditEntry } from '@churngrid/contract';
import { desc, schema, sql, type Tenant, type Tx } from '@churngrid/db';

export { type AnchorStore, anchorAll, compareWithAnchors, FileAnchors, type Head } from './anchor.ts';

/**
 * Adds an entry to the chain of the current tenant, inside the same transaction as the change it describes.
 * If one fails, neither happens.
 */
export async function append(tx: Tx, tenant: Tenant, entry: NewAuditEntry): Promise<number> {
  const e = NewAuditEntry.parse(entry);
  const [row] = await tx.execute<{ seq: string }>(sql`select churngrid.ledger_append(
    ${e.type}, ${JSON.stringify(tenant.actor)}::jsonb, ${e.goal}, ${e.text}, ${e.ref},
    ${e.detail === null ? null : JSON.stringify(e.detail)}::jsonb) as seq`);
  if (!row) throw new Error('The audit entry was not written');
  return Number(row.seq);
}

export interface Checked {
  ok: boolean;
  entries: number;
  /** Entries whose detail was removed for a legal reason. The entry itself is still there. */
  removed: number;
  brokenAt: number | null;
  reason: string | null;
  head: string | null;
}

/** Works out every fingerprint again and names the first entry that does not fit (FR-109). */
export async function check(tx: Tx): Promise<Checked> {
  const [r] = await tx.execute<{
    entries: string;
    removed: string;
    broken_at: string | null;
    reason: string | null;
    head: string | null;
  }>(sql`select entries, removed, broken_at, reason, encode(head, 'hex') as head from churngrid.ledger_check()`);
  if (!r) throw new Error('The chain could not be checked');
  return {
    ok: r.broken_at === null,
    entries: Number(r.entries),
    removed: Number(r.removed),
    brokenAt: r.broken_at === null ? null : Number(r.broken_at),
    reason: r.reason,
    head: r.head,
  };
}

export async function latest(tx: Tx, limit = 50) {
  const rows = await tx.select().from(schema.ledgerEntries).orderBy(desc(schema.ledgerEntries.seq)).limit(limit);
  return rows.map((r) => ({ ...r, type: r.type as AuditType }));
}
