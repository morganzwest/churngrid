import type { ColumnType } from '@churngrid/contract';

interface Table {
  name?: string | null;
  columns: { name: string; type: ColumnType; unique: boolean; keep: boolean }[];
}
const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const one = (many: string) => many.replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
/** What an ID is called in every table. The plain `id` of a table called clients is what others call `client_id`. */
const called = (t: Table, name: string) => (plain(name) === 'id' && t.name ? `${one(plain(t.name))}id` : plain(name));
const NAMED = /(^|[_ -])(id|ref|code|no|number|key)$|[a-z](Id|ID|Ref)$/;

/**
 * The column each table is split up by, so that one record's rows are found quickly. A guess, made before anybody has
 * said what a record is: an ID that several tables share, or else a table's own. The data map can change it.
 */
export function guessKeys(tables: readonly Table[]): (string | null)[] {
  const can = (c: Table['columns'][number]) => c.keep && (c.type === 'id' || (NAMED.test(c.name) && c.type !== 'date'));
  const shared = new Map<string, number>();
  for (const t of tables)
    for (const name of new Set(t.columns.filter(can).map((c) => called(t, c.name))))
      shared.set(name, (shared.get(name) ?? 0) + 1);
  const most = Math.max(0, ...shared.values());
  const winner = most > 1 ? [...shared].find(([, n]) => n === most)?.[0] : undefined;
  return tables.map((t) => {
    const possible = t.columns.filter(can);
    const found =
      possible.find((c) => called(t, c.name) === winner) ?? possible.find((c) => c.unique) ?? possible[0] ?? undefined;
    return found?.name ?? null;
  });
}
