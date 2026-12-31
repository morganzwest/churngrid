import { asc, desc, eq, isNull, schema, sql, type Tx } from '@churngrid/db';
import { type Parts, type Place, readManifest } from '@churngrid/sources';
import type { Workspace } from './parts.ts';
import type { Table } from './suggest.ts';

const { sources, sourceTables, schemaVersions, snapshots } = schema;

/** A table as it is in the copy that is in use. */
export interface Copied extends Table {
  source: { id: string; name: string };
  place: Place;
  /** Values that did not fit the type of their column, and are blank in the copy. */
  misfits: { column: string; count: number }[];
  /** Rows that were left out because their ID is nearly that of an erased record. */
  alike: number;
  /** Changes when a single value does. */
  fingerprint: string;
}

/** Two tables can have the same name. Then it is said where each comes from. */
export const apart = (tables: { id: string; label: string; source: string }[]) =>
  new Map(
    tables.map(({ id, label, source }) => [
      id,
      tables.some((t) => t.id !== id && t.label === label) ? `${label}, from ${source}` : label,
    ]),
  );
/** What every table is called, also those whose source was removed, for the versions that used them. */
export async function labels(tx: Tx): Promise<Map<string, string>> {
  const rows = await tx
    .select({ id: sourceTables.id, label: sourceTables.label, source: sources.name })
    .from(sourceTables)
    .innerJoin(sources, eq(sources.id, sourceTables.sourceId));
  return apart(rows);
}

/** Tables whose copies were deleted after their source was removed, and every name in them. */
export async function cleared(tx: Tx): Promise<Set<string>> {
  const rows = await tx
    .select({ id: sourceTables.id })
    .from(sourceTables)
    .innerJoin(sources, eq(sources.id, sourceTables.sourceId))
    .where(sql`${sources.clearedAt} is not null`);
  return new Set(rows.map((r) => r.id));
}

/** Every table that has been copied, with its newest copy and the columns in it, in the order in which they were added. */
export async function newest(tx: Tx) {
  const all = await tx.select().from(sources).where(isNull(sources.removedAt)).orderBy(asc(sources.createdAt));
  const tables = await tx.select().from(sourceTables).orderBy(asc(sourceTables.position));
  const last = await tx
    .selectDistinctOn([snapshots.sourceId])
    .from(snapshots)
    .orderBy(snapshots.sourceId, desc(snapshots.number));
  const shapes = await tx
    .select({ sourceId: schemaVersions.sourceId, number: schemaVersions.number, tables: schemaVersions.tables })
    .from(schemaVersions);
  return all.flatMap((source) => {
    const copy = last.find((l) => l.sourceId === source.id);
    const shape = shapes.find((s) => s.sourceId === source.id && s.number === copy?.shape);
    return tables
      .filter((t) => t.sourceId === source.id)
      .flatMap((t) => {
        const kept = copy?.tables[t.id];
        return kept && shape
          ? [{ source, table: t, kept, columns: (shape.tables[t.id] ?? []).filter((c) => c.keep) }]
          : [];
      });
  });
}
export async function tablesNow(o: Pick<Parts, 'db' | 'store'>, tenant: Workspace): Promise<Copied[]> {
  const found = await o.db.withTenant(tenant, newest);
  const called = apart(found.map(({ table: { id, label }, source }) => ({ id, label, source: source.name })));
  return Promise.all(
    found.map(async ({ source, table, kept, columns }) => {
      const {
        rows,
        key,
        parts,
        misfits,
        alike,
        columns: stats,
      } = await readManifest(o.store, tenant, table.id, kept.at);
      return {
        id: table.id,
        label: called.get(table.id) ?? table.label,
        rows,
        source: { id: source.id, name: source.name },
        place: { table: table.id, key, parts },
        misfits,
        alike,
        fingerprint: kept.fingerprint,
        columns: stats.map((c) => ({ ...c, type: columns.find((p) => p.name === c.name)?.type ?? 'text' })),
      };
    }),
  );
}
