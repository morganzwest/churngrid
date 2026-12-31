import { monthName, ReportData, reportName, withoutRecords } from '@churngrid/contract';
import { asc, type Db, eq, schema } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { dayOf, type WithEngine } from '@churngrid/recipes';
import type { Workspace } from '@churngrid/sources';
import { cut, fingerprintOf, write } from './work.ts';

const { reports } = schema;
type Ids = ReadonlyMap<string, readonly string[]>;
/** Everybody whom a report names. */
const listed = ({ top, left, forecast }: ReportData) => {
  const { large } = forecast ?? {};
  return [...top, ...left, ...(large ? [large] : []), ...(large?.second ? [large.second] : [])];
};
/** Every report with the file of its figures. */
async function* kept(o: Pick<WithEngine, 'db' | 'store'>, tenant: Workspace) {
  const all = await o.db.withTenant(tenant, (tx) => tx.select().from(reports).orderBy(asc(reports.number)));
  for (const report of all) {
    const file = await o.store.readAll(tenant, { kind: 'report', report: report.id, file: 'report.json' });
    yield { report, file, data: ReportData.parse(JSON.parse(file.toString())) };
  }
}

/** The names of the reports that name one of these records of each question. */
export async function reportsWith(o: Pick<WithEngine, 'db' | 'store'>, tenant: Workspace, ids: Ids): Promise<string[]> {
  const found: string[] = [];
  for await (const { report, data } of kept(o, tenant))
    if (withoutRecords(data, new Set(ids.get(report.goalId)), data.made)) found.push(reportName(report.number));
  return found;
}

/** Everybody whom a report about these questions names, with the day on which it was made. */
export async function listedInReports(
  o: Pick<WithEngine, 'db' | 'store'>,
  tenant: Workspace,
  goals: string[],
): Promise<{ id: string; name: string | null; day: string }[]> {
  const found = [];
  for await (const { report, data } of kept(o, tenant))
    if (goals.includes(report.goalId))
      for (const { id, name } of listed(data)) found.push({ id, name, day: dayOf(report.madeAt) });
  return found;
}

/** Who has exactly this name in a report about one question. Reports stay when the copies that they came from have gone. */
export async function namedInReports(
  o: Pick<WithEngine, 'db' | 'store'>,
  tenant: Workspace,
  asked: { goal: string; name: string },
): Promise<string[]> {
  const name = cut(asked.name.trim());
  const found = new Set<string>();
  for await (const { report, data } of kept(o, tenant))
    if (report.goalId === asked.goal) for (const one of listed(data)) if (one.name === name) found.add(one.id);
  return [...found];
}

/** What these records of each question are called in reports, for as long as those are kept. */
export async function namesInReports(
  o: Pick<WithEngine, 'db' | 'store'>,
  tenant: Workspace,
  ids: Ids,
): Promise<string[]> {
  const found = new Set<string>();
  for await (const { report, data } of kept(o, tenant))
    for (const { id, name } of listed(data)) if (name !== null && ids.get(report.goalId)?.includes(id)) found.add(name);
  return [...found];
}

/**
 * Takes records out of every finished report, which nothing else ever changes (FR-161). Gives how many reports had one.
 * `keeper` is the only connection that may do it.
 */
export async function eraseFromReports(
  o: Pick<WithEngine, 'db' | 'store'> & { keeper: Db },
  tenant: Workspace,
  ids: Ids,
): Promise<number> {
  let changed = 0;
  for await (const { report, file, data } of kept(o, tenant)) {
    const now = withoutRecords(data, new Set(ids.get(report.goalId)), dayOf(new Date()));
    // Without the record, but not as it was written down: an earlier try stopped between the file and its fingerprint
    const half = data.changed !== null && fingerprintOf(file) !== report.fingerprint;
    if (!now && !half) continue;
    const fingerprint = await write(o, tenant, report, now ?? data);
    await o.keeper.withTenant(tenant, async (tx) => {
      await tx.update(reports).set({ fingerprint, changedAt: new Date() }).where(eq(reports.id, report.id));
      await append(tx, tenant, {
        type: 'report.changed',
        text: `${reportName(report.number)}: one record erased from the ${monthName(report.month)} report`,
        ...{ goal: report.goalId, ref: report.id, detail: { before: report.fingerprint, fingerprint } },
      });
    });
    changed += 1;
  }
  return changed;
}
