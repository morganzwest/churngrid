import { AUDIT_GROUPS, AUDIT_TYPES, type AuditGroup, type AuditType, auditGroup } from '@churngrid/contract';
import { and, desc, eq, gt, inArray, lt, lte, schema, sql, type Tx } from '@churngrid/db';

const { ledgerEntries: entries } = schema;

export interface Wanted {
  group?: AuditGroup | undefined;
  /** The ID of a person, a key or a part of ChurnGrid itself. */
  actor?: string | undefined;
  days?: number | undefined;
  search?: string | undefined;
  /** Only entries older than this number. */
  before?: number | undefined;
  /** Nothing newer than this number. */
  upTo?: number | undefined;
}
const typesOf = (group: AuditGroup): AuditType[] => AUDIT_TYPES.filter((t) => auditGroup(t) === group);

const where = (w: Wanted) => {
  // In a search, % and _ are only letters
  const like = w.search && `%${w.search.replace(/[\\%_]/g, '\\$&')}%`;
  return and(
    w.group && w.group in AUDIT_GROUPS ? inArray(entries.type, typesOf(w.group)) : undefined,
    w.actor ? eq(sql`${entries.actor}->>'id'`, w.actor) : undefined,
    w.days ? gt(entries.at, sql`now() - make_interval(days => ${w.days})`) : undefined,
    like
      ? sql`(${entries.text} ilike ${like} or ${entries.type} ilike ${like} or ${entries.ref} ilike ${like})`
      : undefined,
    w.before ? lt(entries.seq, w.before) : undefined,
    w.upTo === undefined ? undefined : lte(entries.seq, w.upTo),
  );
};

/** One chain, newest first. The tenant decides which: the organisation's, or a workspace's. */
export async function read(tx: Tx, wanted: Wanted = {}, limit = 50) {
  const rows = await tx.select().from(entries).where(where(wanted)).orderBy(desc(entries.seq)).limit(limit);
  return rows.map(({ prev, hash, detailHash, orgId: _, ...e }) => ({
    ...e,
    type: e.type as AuditType,
    actor: e.actor as { kind: 'person' | 'key' | 'system'; id: string; route: string; address: string | null },
    prev: Buffer.from(prev).toString('hex'),
    hash: Buffer.from(hash).toString('hex'),
    detailHash: Buffer.from(detailHash).toString('hex'),
  }));
}
export type Entry = Awaited<ReturnType<typeof read>>[number];

export const count = (tx: Tx, wanted: Wanted): Promise<number> => tx.$count(entries, where(wanted));

/** Everybody and everything that appears in this chain. */
export async function actors(tx: Tx): Promise<{ kind: string; id: string }[]> {
  return tx
    .selectDistinct({ kind: sql<string>`${entries.actor}->>'kind'`, id: sql<string>`${entries.actor}->>'id'` })
    .from(entries);
}
