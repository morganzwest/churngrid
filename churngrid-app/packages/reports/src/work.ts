import { createHash } from 'node:crypto';
import { idOf, Month, MonthResult, monthName, newId, REPORT_LISTED, ReportData, reportName } from '@churngrid/contract';
import { and, type Db, desc, eq, gte, inArray, lt, schema, sql, type Tx, versionTested } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { tell } from '@churngrid/notifications';
import { CannotDo, enqueue, type Handler } from '@churngrid/queue';
import { dayOf, type WithEngine } from '@churngrid/recipes';
import { bandOf, SYSTEM } from '@churngrid/scores';
import { goal } from '@churngrid/settings';
import { askService, type Workspace } from '@churngrid/sources';
import { copiedOf, dataOf, type ImpactPage, ready, Watching } from '@churngrid/watching';
import { z } from 'zod';
import { dueMonth, firstOf, isReady, lastOf, monthsFrom, passed, runFor } from './months.ts';
import { reportPdf } from './pdf.ts';

const { jobs, modelVersions, reportPeople, reports, reportSettings, runs, scores, workspaces } = schema;
export const REPORT = 'report';
export const Refs = z.object({ report: idOf('report'), goal: idOf('goal'), month: Month });

export const jobsOf = (goalId: string) => and(eq(jobs.kind, REPORT), sql`${jobs.refs} ->> 'goal' = ${goalId}`);
export const open = inArray(jobs.status, ['waiting', 'running']);
export const ask = (tx: Tx, tenant: Workspace, goalId: string, month: string) =>
  enqueue(tx, tenant, { kind: REPORT, refs: { report: newId('report'), goal: goalId, month } });

/** On the 2nd of each month, about the month before, or later if the data is not copied every day (FR-160). */
export async function makeDue(db: Db, now = new Date()): Promise<void> {
  const month = dueMonth(now);
  const due = await db.withoutTenant((tx) =>
    tx.execute<{ org_id: string; workspace_id: string; goal_id: string }>(
      sql`select * from churngrid.reports_due(${month})`,
    ),
  );
  for (const { org_id: orgId, workspace_id: workspaceId, goal_id: goalId } of due) {
    const tenant = { orgId, workspaceId, actor: SYSTEM };
    await db.withTenant(tenant, async (tx) => {
      const main = (await ready(tx, goalId))?.settings.map.body.map.main;
      if (main && !isReady(month, await copiedOf(tx, main), dayOf(now))) return;
      // Another worker may have been first, or somebody asks for one at this moment
      const mine = and(eq(reportSettings.goalId, goalId), lt(reportSettings.done, month));
      const [found] = await tx.select().from(reportSettings).where(mine).for('update');
      // One at a time. This is looked at again in a minute
      if (!found || (await tx.$count(jobs, and(jobsOf(goalId), open))) > 0) return;
      await tx.update(reportSettings).set({ done: month }).where(mine);
      await ask(tx, tenant, goalId, month);
    });
  }
}

export const fingerprintOf = (file: Uint8Array) => createHash('sha256').update(file).digest('hex');
/** Nobody's name needs more, and a cell can hold thousands of letters. */
export const cut = (name: string) => (name.length > 120 ? `${[...name].slice(0, 119).join('')}…` : name);
/** Puts both files there. The same report always gives the same two, so a job that begins again changes nothing. */
export async function write(
  o: Pick<WithEngine, 'store'>,
  tenant: Workspace,
  report: { id: string; number: number },
  data: ReportData,
  signal?: AbortSignal,
): Promise<string> {
  const file = Buffer.from(JSON.stringify(ReportData.parse(data)));
  const fingerprint = fingerprintOf(file);
  const pdf = await reportPdf(data, { number: report.number, fingerprint });
  // Whoever has lost the job must not write over what another worker has made of it since
  signal?.throwIfAborted();
  const how = { replace: true };
  await o.store.write(tenant, { kind: 'report', report: report.id, file: 'report.pdf' }, pdf, how);
  await o.store.write(tenant, { kind: 'report', report: report.id, file: 'report.json' }, file, how);
  return fingerprint;
}

/** Whatever a report that was never finished has left behind. */
export async function clear(o: Pick<WithEngine, 'store'>, tenant: Workspace, report: string): Promise<void> {
  for (const file of ['report.json', 'report.pdf'] as const)
    await o.store.remove(tenant, { kind: 'report', report, file });
}

/** Every run of a question, the newest first. */
export const runsOf = (tx: Tx, goalId: string) =>
  tx
    .select({ run: runs, version: modelVersions.number, tested: versionTested })
    .from(runs)
    .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
    .where(eq(runs.goalId, goalId))
    .orderBy(desc(runs.day), desc(runs.at), desc(runs.id))
    .then((rows) => rows.map(({ run, ...by }) => ({ ...run, ...by })));

export const make = (o: WithEngine): Handler => ({
  async run(work) {
    const { tenant } = work;
    const { report: id, goal: goalId, month } = Refs.parse(work.refs);
    const [first, last] = [firstOf(month), lastOf(month)];
    const found = await o.db.withTenant(tenant, async (tx) => {
      const now = await ready(tx, goalId);
      if (!now) throw new CannotDo('A report needs a version that is live. Put one live, and score everyone.');
      const { question } = await goal(tx, goalId);
      if (!now.dated)
        throw new CannotDo(
          `A report counts how many ${question.nouns} ${question.past} in the month, and the live version only learned a yes or a no. Choose a date column in the data map, train again, and put the new version live.`,
        );
      const all = await runsOf(tx, goalId);
      const run = runFor(all, month);
      if (!run)
        throw new CannotDo(`Nobody was scored near the end of ${monthName(month)}, so there is nothing to report.`);
      const top = await tx
        .select()
        .from(scores)
        .where(and(eq(scores.goalId, goalId), eq(scores.runId, run.id)))
        .orderBy(sql`${scores.value} desc nulls last`, desc(scores.chance), scores.rank)
        .limit(REPORT_LISTED);
      const [settings] = await tx.select().from(reportSettings).where(eq(reportSettings.goalId, goalId));
      const [workspace] = await tx
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, tenant.workspaceId));
      // The first of a month is compared with the last before it, and of the same version, or the difference says nothing
      const before = all.find((r) => r.day < first && r.day < run.day);
      const earlier = before?.versionId === run.versionId ? before : undefined;
      return {
        ...{ now, question, run, top, workspace: workspace?.name ?? '' },
        names: settings?.names ?? true,
        horizons: new Map(all.map((r) => [r.id, r.horizon])),
        // From the same chance on, wherever high risk began at that time
        earlier: earlier && {
          day: earlier.day,
          high: await tx.$count(
            scores,
            and(eq(scores.goalId, goalId), eq(scores.runId, earlier.id), gte(scores.chance, run.high)),
          ),
        },
      };
    });
    const { now, question, run, names } = found;
    work.progress(10, 'Comparing the start and the end of the month');
    const { who, ...flow } = MonthResult.parse(
      await askService(
        o.engine,
        o.tokens,
        work,
        { for: 'engine', kind: 'watch' },
        { do: 'month', prepared: await dataOf(o, tenant, goalId, now), first, last },
        (percent) => work.progress(10 + percent * 0.7, 'Comparing the start and the end of the month'),
      ),
    );
    work.progress(85, 'Writing the report');
    // The same as people see on these pages, whatever month it is about
    const watching = new Watching({ db: o.db });
    const forecast = (await watching.forecast(tenant, goalId)).look.said;
    const past = (await watching.monitor(tenant, goalId)).past.said?.result.runs ?? [];
    const { look } = await watching.impact(tenant, { goal: goalId, page: 0 });
    // The newest whose days had all passed by the end of the month
    const known = past
      .flatMap(({ id, day, version, scored, expected, left }) => {
        const horizon = found.horizons.get(id) as ReportData['question']['horizon'] | undefined;
        return horizon && passed(day, horizon, last)
          ? [{ day, version, horizon, records: scored, expected, left }]
          : [];
      })
      .at(-1);
    const { given, contact, number } = await o.db.withTenant(tenant, async (tx) => ({
      given: await lastScores(tx, goalId, who),
      contact: look.said && (await contactOf(tx, goalId, look.said)),
      number: (await tx.select({ n: sql<number>`coalesce(max(${reports.number}), 0) + 1` }).from(reports))[0]?.n ?? 1,
    }));
    const named = (record: string, name: string | null) => ({ id: record, name: names ? cut(name ?? record) : null });
    const left = who.map(({ record_id, name, day, money, joined }) => {
      const score = given.get(record_id);
      return {
        ...{ ...named(record_id, name), day, money, joined },
        ...{ chance: score?.chance ?? null, band: score ? bandOf(score.chance, score) : null },
      };
    });
    const large = forecast?.result.large;
    const shown = [run, ...given.values(), ...(forecast?.result.missing === null ? [forecast] : [])];
    const data: ReportData = {
      ...{ month, workspace: found.workspace, question, made: dayOf(new Date()), changed: null, names },
      run: {
        ...{ day: run.day, version: run.version, horizon: run.horizon as ReportData['run']['horizon'] },
        ...{ records: run.records, high: run.highRecords, value: run.value, unvalued: run.unvalued },
      },
      untested: [...new Set(shown.filter((by) => !by.tested).map((by) => by.version))].sort((a, b) => a - b),
      bands: { high: run.high, medium: run.medium },
      earlier: found.earlier ?? null,
      flow,
      left: left.slice(0, REPORT_LISTED),
      warned: {
        scored: left.filter((r) => r.band !== null).length,
        marked: left.filter((r) => r.band === 'high' || r.band === 'medium').length,
      },
      top: found.top.map(({ recordId, name, owner, money, chance, value }) => {
        return { ...named(recordId, name), owner: owner && cut(owner), money, chance, value };
      }),
      forecast:
        forecast && forecast.result.missing === null
          ? {
              ...{ day: forecast.day, version: forecast.version, total: forecast.result.total },
              months: forecast.result.months.map(({ expected, low, high }) => ({ expected, low, high })),
              large: large
                ? {
                    ...{ ...named(large.record, large.name), money: large.money, chance: large.chance },
                    ...{ others: large.others, second: large.second && named(large.second.record, large.second.name) },
                  }
                : null,
            }
          : null,
      contact,
      past: known ?? null,
    };
    const fingerprint = await write(o, tenant, { id, number }, data, work.signal);
    return {
      save: async (tx) => {
        const { orgId, workspaceId, actor } = tenant;
        await tx.insert(reports).values({
          ...{ id, orgId, workspaceId, goalId, number, month, version: run.version, fingerprint, person: actor.id },
          ...(look.said ? { contactDay: look.said.day, contact: look.said.result.all.answer } : {}),
        });
        await append(tx, tenant, {
          type: 'report.made',
          text: `${reportName(number)}: ${monthName(month)} report made`,
          ...{ goal: goalId, ref: id, detail: { fingerprint, month, version: run.version } },
        });
        const told = await tx.select().from(reportPeople).where(eq(reportPeople.goalId, goalId));
        for (const { userId } of told)
          await tell(tx, tenant, { kind: 'report.ready', ref: id, goal: goalId, to: userId, person: actor.id });
      },
    };
  },
  async stopped(tx, tenant, how, _problem, refs) {
    const { report: id, goal } = Refs.parse(refs);
    // Another worker has finished it since
    if ((await tx.$count(reports, eq(reports.id, id))) > 0) return;
    await clear(o, tenant, id);
    // Nobody waits in front of the page for one that the clock began
    if (how === 'failed' && tenant.actor.kind === 'system')
      await tell(tx, tenant, { kind: 'report.failed', ref: goal, goal });
  },
});

type Who = MonthResult['who'];
type Last = { id: string; chance: number; high: number; medium: number; version: number; tested: boolean };
/** The last chance that each of them got before the day on which they left, with the bands and the version of that run. */
async function lastScores(tx: Tx, goalId: string, who: Who) {
  const rows = await tx.execute<Last>(sql`
    select w.id, s.*
      from jsonb_to_recordset(${JSON.stringify(who.map((w) => ({ id: w.record_id, day: w.day })))}::jsonb)
           as w(id text, day text)
     cross join lateral (
       select s.chance, r.high, r.medium, ${modelVersions.number} as version, ${versionTested} as tested
         from ${scores} s join ${runs} r on r.id = s.run_id and r.goal_id = s.goal_id
         join ${modelVersions} on ${modelVersions.id} = r.version_id
        where s.goal_id = ${goalId} and s.record_id = w.id and r.day < w.day
        order by r.day desc, s.at desc limit 1) s`);
  return new Map(rows.map(({ id, ...score }) => [id, score]));
}

/** What the comparison says. A difference only when it was the same in the calendar month before (FR-146). */
async function contactOf(
  tx: Tx,
  goalId: string,
  { day, result }: NonNullable<ImpactPage['look']['said']>,
): Promise<ReportData['contact']> {
  const { answer, contacts, contacted, similar, difference, low, high } = result.all;
  const before = monthsFrom(day.slice(0, 7), -1);
  const [earlier] = await tx
    .select({ contact: reports.contact })
    .from(reports)
    .where(and(eq(reports.goalId, goalId), sql`to_char(${reports.contactDay}, 'YYYY-MM') = ${before}`))
    .orderBy(desc(reports.contactDay), desc(reports.number))
    .limit(1);
  const clear = answer === 'more_staying' || answer === 'more_leaving';
  return clear && earlier?.contact !== answer
    ? {
        ...{ day, answer: 'unconfirmed', contacts, contacted: null, similar: null },
        ...{ difference: null, low: null, high: null, money: null },
      }
    : { day, answer, contacts, contacted, similar, difference, low, high, money: result.money };
}
