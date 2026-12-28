import { contactsOf } from '@churngrid/actions';
import {
  DriftResult,
  ForecastResult,
  ImpactResult,
  idOf,
  PastResult,
  type PastRun,
  type TrainResult,
} from '@churngrid/contract';
import { and, asc, desc, eq, schema, sql, type Tx } from '@churngrid/db';
import { suggest } from '@churngrid/models';
import { CannotDo, enqueue, type Handler } from '@churngrid/queue';
import { dayOf, gathered, type WithEngine } from '@churngrid/recipes';
import {
  bundleOf,
  CHANGED,
  liveVersion,
  SYSTEM,
  allWork as scoreWork,
  settingsOf,
  type WithAddress,
} from '@churngrid/scores';
import { live } from '@churngrid/settings';
import { askService, type Workspace } from '@churngrid/sources';
import { z } from 'zod';
import { daysBetween, runsFor, worthTraining } from './rules.ts';

const { jobs, LOOKS, runs, watches } = schema;
const KIND = 'watch';
const HOUR = 3600;
export type LookKind = (typeof LOOKS)[number];
const Refs = z.object({ goal: idOf('goal'), look: z.enum(LOOKS) });

const jobsOf = (goalId: string, look: LookKind) =>
  and(eq(jobs.kind, KIND), sql`${jobs.refs} ->> 'goal' = ${goalId} and ${jobs.refs} ->> 'look' = ${look}`);
/** The newest job for one look. */
export async function lastJob(tx: Tx, goalId: string, look: LookKind) {
  const [last] = await tx
    .select({ status: jobs.status, problem: jobs.problem })
    .from(jobs)
    .where(jobsOf(goalId, look))
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(1);
  return last;
}

/** What the version that is live can be asked about at all. */
export async function ready(tx: Tx, goalId: string) {
  const now = await liveVersion(tx, goalId);
  if (!now) return;
  const settings = await settingsOf(tx, goalId, now.dataset);
  return { ...now, settings, dated: settings.map.body.map.outcome.kind === 'date' };
}

/**
 * The forecast is about the newest scores, so it follows every run. The others change slowly, and one look a day is
 * enough unless somebody asks or another version went live.
 */
export async function lookAgain(tx: Tx, tenant: Workspace, goalId: string, asked = false): Promise<void> {
  const now = await ready(tx, goalId);
  if (!now) return;
  const known = await tx.select().from(watches).where(eq(watches.goalId, goalId));
  const today = dayOf(new Date());
  for (const look of LOOKS) {
    if (!now.dated && (look === 'past' || look === 'impact')) continue;
    const last = known.find((k) => k.look === look);
    if (!asked && look !== 'forecast' && last?.versionId === now.version.id && last.day === today) continue;
    const [waiting] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(jobsOf(goalId, look), eq(jobs.status, 'waiting'), eq(jobs.cancelAsked, false)))
      .limit(1)
      // It cannot begin before what this transaction has changed can be read
      .for('update');
    if (!waiting) await enqueue(tx, tenant, { kind: KIND, refs: { goal: goalId, look } });
  }
}

type Now = NonNullable<Awaited<ReturnType<typeof ready>>>;
type Run = Pick<typeof runs.$inferSelect, 'id' | 'versionId' | 'day' | 'horizon' | 'high' | 'at'>;
const RUN = {
  id: runs.id,
  versionId: runs.versionId,
  day: runs.day,
  horizon: runs.horizon,
  high: runs.high,
  at: runs.at,
};
/** The first run of a month stands for the month, as far back as this many of them. */
const MONTHS = 36;
const firstOfMonths = async (tx: Tx, goalId: string): Promise<Run[]> =>
  (
    await tx
      .selectDistinctOn([sql`left(${runs.day}, 7)`], RUN)
      .from(runs)
      .where(eq(runs.goalId, goalId))
      .orderBy(desc(sql`left(${runs.day}, 7)`), asc(runs.at))
      .limit(MONTHS)
  ).reverse();
/** Chances for another number of days cannot be compared with what happened in this one. */
const everyRun = (tx: Tx, goalId: string, horizon: number): Promise<Run[]> =>
  tx
    .select(RUN)
    .from(runs)
    .where(and(eq(runs.goalId, goalId), eq(runs.horizon, horizon)))
    .orderBy(asc(runs.day), asc(runs.at));

const RESULTS = { forecast: ForecastResult, drift: DriftResult, past: PastResult, impact: ImpactResult };

const watch = (o: WithEngine): Handler => ({
  async run(work) {
    const { tenant } = work;
    const { goal, look } = Refs.parse(work.refs);
    const found = await o.db.withTenant(tenant, async (tx) => {
      const now = await ready(tx, goal);
      if (!now) return;
      const [run] = await tx
        .select(RUN)
        .from(runs)
        .where(and(eq(runs.goalId, goal), eq(runs.versionId, now.version.id)))
        .orderBy(desc(runs.at))
        .limit(1);
      const contacts = look === 'impact' ? await contactsOf(tx, goal) : [];
      const past =
        look === 'past'
          ? await firstOfMonths(tx, goal)
          : runsFor(
              contacts.length > 0 ? await everyRun(tx, goal, now.settings.horizon) : [],
              contacts.map((c) => c.at),
            );
      return run && { now, run, contacts, past };
    });
    // Another version went live a moment ago. The run that follows asks again
    if (!found) return {};
    const { now, run, contacts, past } = found;
    if (look === 'impact' && contacts.length === 0) return {};
    const passed = async (r: Run): Promise<PastRun> => ({
      id: r.id,
      version: r.versionId,
      as_of: r.day,
      horizon: r.horizon as PastRun['horizon'],
      high: r.high,
      results: await o.store.pass(tenant, { kind: 'run', run: r.id }, HOUR),
    });
    const body = {
      forecast: async () => ({
        map: now.settings.map.body.map,
        run: await passed(run),
        windows: (now.version.result as TrainResult).windows
          .filter((w) => w.learned)
          .map(({ days, dates }) => ({ days, dates })),
      }),
      drift: async () => ({
        bundle: await bundleOf(o, tenant, now.version),
        prepared: await dataOf(o, tenant, goal, now),
      }),
      past: async () => ({
        prepared: await dataOf(o, tenant, goal, now),
        runs: await Promise.all(past.map(passed)),
      }),
      impact: async () => ({
        // A contact from before the first score cannot be compared, so copies are not spread over its time
        prepared: await dataOf(o, tenant, goal, now, contacts.find((c) => c.at >= (past[0]?.day ?? ''))?.at),
        runs: await Promise.all(past.map(passed)),
        contacts,
      }),
    }[look];
    const answer = await askService(
      o.engine,
      o.tokens,
      work,
      { for: 'engine', kind: 'watch' },
      { do: look, ...(await body()) },
      (percent, doing) => work.progress(percent, doing),
    );
    const result = RESULTS[look].parse(answer);
    return {
      save: async (tx) => {
        const place = { orgId: tenant.orgId, workspaceId: tenant.workspaceId, goalId: goal, look };
        const what = {
          versionId: now.version.id,
          runId: run.id,
          runAt: run.at,
          // The forecast is about the scores, however late somebody asks for it
          day: look === 'forecast' ? run.day : dayOf(new Date()),
          at: new Date(),
          result,
        };
        await tx
          .insert(watches)
          .values({ ...place, ...what })
          .onConflictDoUpdate({
            target: [watches.goalId, watches.look],
            set: what,
            setWhere: sql`${watches.runAt} <= excluded.run_at`,
          });
        if (look === 'drift') await renew(tx, tenant, goal, now, result as DriftResult);
      },
    };
  },
});

/** The facts are the ones of the version that is live, whatever the settings are by now. */
export async function dataOf(o: WithEngine, tenant: Workspace, goal: string, now: Now, since?: string) {
  const { map, recipe, horizon } = now.settings;
  const { data } = await gathered(o, tenant, {
    goal,
    map: map.body.map,
    mapNumber: map.number,
    recipe,
    since,
  }).catch((error) => {
    throw error instanceof CannotDo ? new CannotDo(CHANGED) : error;
  });
  return { ...data, horizon };
}

export const ageOf = (version: { createdAt: Date }) => daysBetween(dayOf(version.createdAt), dayOf(new Date()));

/** By the retraining rules. Whoever asked for the look did not ask for a training, so that is ChurnGrid's own (FR-98). */
async function renew(tx: Tx, tenant: Workspace, goalId: string, now: Now, drift: DriftResult): Promise<void> {
  const policy = await live(tx, goalId, 'policy');
  if (!policy?.body.auto || (await liveVersion(tx, goalId))?.version.id !== now.version.id) return;
  const why = worthTraining(policy.body, ageOf(now.version), drift);
  if (!why) return;
  const { number, result } = now.version;
  await suggest(
    tx,
    { ...tenant, actor: SYSTEM },
    {
      goal: goalId,
      methods: (result as TrainResult).methods.map((m) => m.method),
      note: `Suggested by ChurnGrid, because ${why.facts.length > 0 ? 'the data has changed' : `version ${number} is ${why.age} days old`}`,
    },
  );
}

/** Everything the worker can do. */
export const allWork = (o: WithAddress): Record<string, Handler> => ({
  ...scoreWork(o, lookAgain),
  [KIND]: watch(o),
});
