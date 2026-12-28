import { erasureName, monthName, type NoticeKind } from '@churngrid/contract';
import { inArray, schema, type Tx } from '@churngrid/db';

const { modelVersions, recordRequests, reports, sources, sourceTables } = schema;

/** What each notice is about, in words: the name of a source or a table, the number of a version or an erasure, or a month. */
export async function aboutOf(tx: Tx, rows: { kind: NoticeKind; ref: string }[]): Promise<Map<string, string>> {
  const refs = (prefix: string) => rows.map((r) => r.ref).filter((ref) => ref.startsWith(`${prefix}_`));
  const found = [
    ...(await tx
      .select({ id: sources.id, name: sources.name })
      .from(sources)
      .where(inArray(sources.id, refs('src')))),
    ...(await tx
      .select({ id: sourceTables.id, name: sourceTables.label })
      .from(sourceTables)
      .where(inArray(sourceTables.id, refs('tbl')))),
    ...(await tx
      .select({ id: modelVersions.id, name: modelVersions.number })
      .from(modelVersions)
      .where(inArray(modelVersions.id, refs('mv')))),
    ...(
      await tx
        .select({ id: recordRequests.id, number: recordRequests.number })
        .from(recordRequests)
        .where(inArray(recordRequests.id, refs('prq')))
    ).map(({ id, number }) => ({ id, name: erasureName(number) })),
    ...(
      await tx
        .select({ id: reports.id, month: reports.month })
        .from(reports)
        .where(inArray(reports.id, refs('rep')))
    ).map(({ id, month }) => ({ id, name: monthName(month) })),
  ];
  return new Map(found.map(({ id, name }) => [id, String(name)]));
}
