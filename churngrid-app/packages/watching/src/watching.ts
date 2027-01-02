import type { ActionKind } from '@churngrid/contract';
import {
  type DriftResult,
  Fault,
  type ForecastResult,
  type ImpactResult,
  type PastResult,
  type Policy,
  type TrainResult,
} from '@churngrid/contract';
import {
  and,
  asc,
  type Db,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  schema,
  sql,
  type Tx,
  versionTested,
} from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { dayOf } from '@churngrid/recipes';
import { lastJob as lastScoring } from '@churngrid/scores';
import { type Goal, goal, inUse, live, rulesNote, save, takeTurns } from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';
import { checkedRules, type RulesForm, seldomCopied, type Worth, worthTraining } from './rules.ts';
import { ageOf, type LookKind, lastJob, lookAgain, ready } from './work.ts';

const { actions, jobs, modelVersions, runs, scores, snapshots, sources, watches } = schema;
const PAGE = 15;

/** What a look has said, and whether another one is on its way. */
export interface Look<T> {
  /** Null until the first one has ended. */
  said: { day: string; version: number; tested: boolean; result: T } | null;
  working: boolean;
  /** Everybody is being scored by a version of which nothing is known here yet. What it says follows by itself. */
  scoring: boolean;
  problem: string | null;
}
interface Named {
  record: string;
  name: string;
}
export interface ForecastPage {
  goal: Goal;
  /** Something on this page is still going on. */
  working: boolean;
  /** The number of the version that is live. */
  live: number | null;
  look: Look<
    Omit<ForecastResult, 'large' | 'movers'> & {
      large: (Omit<NonNullable<ForecastResult['large']>, 'second'> & Named & { second: Named | null }) | null;
      movers: (ForecastResult['movers'][number] & Named)[];
    }
  >;
  /** What the same version expected about months that it had not learned from, for its longest window. */
  tested: { days: number; dates: { as_of: string; rows: number; expected: number; left: number }[] } | null;
}
export interface MonitorPage {
  goal: Goal;
  working: boolean;
  live: { number: number; age: number; horizon: number } | null;
  /** The day of the newest copy of the main table. Nothing is known about any day after it. */
  copied: string | null;
  /** The question knows when each record left. Otherwise nobody can say whether a past score came true. */
  dated: boolean;
  drift: Look<DriftResult>;
  past: Look<{ waiting: number; runs: (PastResult['runs'][number] & { day: string; version: number })[] }>;
  worth: Worth | null;
  rules: Policy & { number: number; person: string; at: Date };
  /** A version that was trained after the one that is live, for a person to look at. */
  newer: number | null;
  training: boolean;
}
export interface ImpactPage {
  goal: Goal;
  working: boolean;
  live: number | null;
  dated: boolean;
  /** In days, as the version learned it. */
  horizon: number;
  /** Finished actions, whether they could be compared or not. */
  finished: number;
  /** The day of the newest copy of the main table. Nothing is known about any day after it. */
  copied: string | null;
  look: Look<Omit<ImpactResult, 'compared'>>;
  /** One page of the ones that could be, newest first. */
  compared: (Named & Omit<ImpactResult['compared'][number], 'id'> & { id: string; kind: ActionKind; on: string })[];
  found: number;
  size: number;
  /** The source of the main table, when its copies come less than once a week. */
  seldom: { id: string; name: string; file: boolean } | null;
}

/** What ChurnGrid sees by looking back and ahead (FR-96 to FR-98 and FR-143 to FR-146). */
export class Watching {
  readonly #db: Db;
  constructor(o: { db: Db }) {
    this.#db = o.db;
  }

  async forecast(tenant: Workspace, goalId: string): Promise<ForecastPage> {
    return this.#look(tenant, async (tx) => {
      const asked = await goal(tx, goalId);
      const now = await ready(tx, asked.id);
      const look = await lookOf<ForecastResult>(tx, asked.id, 'forecast');
      const page = { goal: asked, live: now?.version.number ?? null, working: look.working || look.scoring };
      if (!look.said) return { ...page, look: { ...look, said: null }, tested: null };
      const { large, movers, ...result } = look.said.result;
      const second = large?.second ? { record_id: large.second } : null;
      const names = await namesOf(tx, asked.id, [...movers, ...(large ? [large] : []), ...(second ? [second] : [])]);
      const [version] = await tx
        .select({ windows: sql<TrainResult['windows']>`${modelVersions.result} -> 'windows'` })
        .from(modelVersions)
        .where(and(eq(modelVersions.goalId, asked.id), eq(modelVersions.number, look.said.version)));
      const longest = version?.windows.filter((w) => w.learned).sort((a, b) => b.days - a.days)[0];
      return {
        ...page,
        look: {
          ...look,
          said: {
            ...look.said,
            result: {
              ...result,
              large: large && { ...names(large), second: second && names(second) },
              movers: movers.map(names),
            },
          },
        },
        tested: longest ? { days: longest.days, dates: longest.dates } : null,
      };
    });
  }

  async monitor(tenant: Workspace, goalId: string): Promise<MonitorPage> {
    return this.#look(tenant, async (tx) => {
      const asked = await goal(tx, goalId);
      const now = await ready(tx, asked.id);
      const policy = await live(tx, asked.id, 'policy');
      if (!policy) throw new Error('A question without retraining rules');
      const drift = await lookOf<DriftResult>(tx, asked.id, 'drift');
      const { said, ...past } = await lookOf<PastResult>(tx, asked.id, 'past');
      const known = new Map(
        (
          await tx
            .select({ id: runs.id, day: runs.day, version: modelVersions.number })
            .from(runs)
            .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
            .where(inArray(runs.id, said?.result.runs.map((r) => r.id) ?? []))
        ).map((r) => [r.id, r]),
      );
      const training = Boolean(
        await tx.$count(
          jobs,
          and(
            eq(jobs.kind, 'train'),
            sql`${jobs.refs} ->> 'goal' = ${asked.id}`,
            inArray(jobs.status, ['waiting', 'running']),
          ),
        ),
      );
      const age = now ? ageOf(now.version) : 0;
      const [newer] = now
        ? await tx
            .select({ number: modelVersions.number })
            .from(modelVersions)
            .where(
              and(
                eq(modelVersions.goalId, asked.id),
                inArray(modelVersions.stage, ['candidate', 'waiting']),
                gt(modelVersions.number, now.version.number),
              ),
            )
            .orderBy(desc(modelVersions.number))
            .limit(1)
        : [];
      return {
        goal: asked,
        live: now ? { number: now.version.number, age, horizon: now.settings.horizon } : null,
        copied: now ? await copiedOf(tx, now.settings.map.body.map.main) : null,
        dated: now?.dated ?? true,
        drift,
        past: {
          ...past,
          said: said && {
            ...said,
            result: {
              waiting: said.result.waiting,
              runs: said.result.runs.flatMap((r) => {
                const run = known.get(r.id);
                return run ? [{ ...r, day: run.day, version: run.version }] : [];
              }),
            },
          },
        },
        // What was seen in the facts of an older version says nothing about this one
        worth: now
          ? worthTraining(policy.body, age, drift.said?.version === now.version.number ? drift.said.result : null)
          : null,
        rules: { ...policy.body, number: policy.number, person: policy.person, at: policy.at },
        newer: newer?.number ?? null,
        training,
        working: drift.working || drift.scoring || past.working || training,
      };
    });
  }
  /** Looks at everything now, and does not wait for the next day. */
  async check(tenant: Workspace, form: { goal: string }): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      if (!(await ready(tx, id))) throw new Fault('not-allowed', 'Put a version live first.');
      if ((await lookOf(tx, id, 'drift')).working)
        throw new Fault('not-allowed', 'ChurnGrid is checking already. Wait until it is done.');
      // First, as when a run is saved. In another order the two could wait for each other
      await append(tx, tenant, { type: 'model.checked', text: 'Monitoring check started by hand', goal: id });
      await lookAgain(tx, tenant, id, true);
    });
  }
  /** `seen` is the version that the person changed. */
  async saveRules(tenant: Workspace, form: RulesForm & { goal: string; seen: number }): Promise<{ number: number }> {
    const rules = checkedRules(form);
    return this.#db.withTenant(tenant, async (tx) => {
      await takeTurns(tx, tenant);
      await inUse(tx, form.goal, 'policy', form.seen);
      return { number: await save(tx, tenant, form.goal, 'policy', { body: rules, note: rulesNote(rules) }) };
    });
  }

  async impact(tenant: Workspace, form: { goal: string; page: number }): Promise<ImpactPage> {
    return this.#look(tenant, async (tx) => {
      const asked = await goal(tx, form.goal);
      const now = await ready(tx, asked.id);
      const first = form.page * PAGE;
      const { said, ...look } = await lookOf<Omit<ImpactResult, 'compared'>>(tx, asked.id, 'impact');
      // Many thousands can have been compared, and only a page of them is read
      const [some] = said
        ? await tx
            .select({
              // An action may have been opened again since
              found: sql<number>`(
                select count(*)::int from jsonb_array_elements(${watches.result} -> 'compared') as e(one)
                  join ${actions} a on a.id = e.one ->> 'id' and a.done_on is not null)`,
              rows: sql<(ImpactResult['compared'][number] & { record: string; kind: ActionKind; on: string })[]>`(
                select coalesce(jsonb_agg(c.one order by c.on_day desc, c.id), '[]') from (
                  select e.one || jsonb_build_object('record', a.record_id, 'kind', a.kind, 'on', a.done_on) as one,
                         a.done_on as on_day, a.id
                    from jsonb_array_elements(${watches.result} -> 'compared') as e(one)
                    join ${actions} a on a.id = e.one ->> 'id' and a.done_on is not null
                   order by a.done_on desc, a.id limit ${PAGE} offset ${first}) c)`,
            })
            .from(watches)
            .where(and(eq(watches.goalId, asked.id), eq(watches.look, 'impact')))
        : [];
      const rows = some?.rows ?? [];
      const names = await namesOf(
        tx,
        asked.id,
        rows.map((r) => ({ record_id: r.record })),
      );
      return {
        goal: asked,
        live: now?.version.number ?? null,
        dated: now?.dated ?? true,
        horizon: now?.settings.horizon ?? asked.question.horizon,
        finished: await tx.$count(actions, and(eq(actions.goalId, asked.id), isNotNull(actions.doneOn))),
        look: { ...look, said },
        working: look.working || look.scoring,
        copied: now ? await copiedOf(tx, now.settings.map.body.map.main) : null,
        compared: rows.map((r) => ({ ...r, name: names({ record_id: r.record }).name })),
        found: some?.found ?? 0,
        size: PAGE,
        seldom: now ? await seldomOf(tx, now.settings.map.body.map.main) : null,
      };
    });
  }

  /** For pages that say whether something is under way. They would never look again if that ended half way through. */
  #look<T>(tenant: Workspace, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#db.withTenant(tenant, work, { oneMoment: true });
  }
}

async function lookOf<T>(tx: Tx, goalId: string, look: LookKind): Promise<Look<T>> {
  const [said] = await tx
    .select({
      day: watches.day,
      stage: modelVersions.stage,
      version: modelVersions.number,
      tested: versionTested,
      // Read by itself, a page at a time
      result: sql<T>`${watches.result} - 'compared'`,
    })
    .from(watches)
    .innerJoin(modelVersions, eq(modelVersions.id, watches.versionId))
    .where(and(eq(watches.goalId, goalId), eq(watches.look, look)));
  const job = await lastJob(tx, goalId, look);
  const isOpen = (status?: string) => status === 'waiting' || status === 'running';
  const { stage, ...rest } = said ?? {};
  return {
    said: said ? (rest as Look<T>['said']) : null,
    working: isOpen(job?.status),
    scoring: stage !== 'live' && isOpen((await lastScoring(tx, goalId))?.status),
    problem: job?.status === 'failed' ? job.problem : null,
  };
}

/** What records are called, by their newest scores. */
async function namesOf(tx: Tx, goalId: string, some: { record_id: string }[]) {
  const ids = [...new Set(some.map((s) => s.record_id))];
  const found = await tx
    .selectDistinctOn([scores.recordId], { id: scores.recordId, name: scores.name })
    .from(scores)
    .where(and(eq(scores.goalId, goalId), inArray(scores.recordId, ids)))
    .orderBy(scores.recordId, desc(scores.at));
  const names = new Map(found.map((f) => [f.id, f.name]));
  return <T extends { record_id: string }>(what: T): T & Named => ({
    ...what,
    record: what.record_id,
    name: names.get(what.record_id) ?? what.record_id,
  });
}

const holds = (table: string) => sql`${snapshots.tables} ? ${table}`;
/** The day up to which this table is known. */
export async function copiedOf(tx: Tx, table: string): Promise<string | null> {
  // One that finds nothing new keeps no copy, and says that the rows are still the same
  const [last] = await tx
    .select({ at: sql<Date>`coalesce(${sources.syncedAt}, ${snapshots.takenAt})`.mapWith(snapshots.takenAt) })
    .from(snapshots)
    .innerJoin(sources, eq(sources.id, snapshots.sourceId))
    .where(holds(table))
    .orderBy(desc(snapshots.takenAt))
    .limit(1);
  return last ? dayOf(last.at) : null;
}

/** Of the last year, which is as long as a habit counts. */
async function seldomOf(tx: Tx, table: string): Promise<ImpactPage['seldom']> {
  const copies = await tx
    .select({ at: snapshots.takenAt, id: sources.id, name: sources.name, kind: sources.kind, every: sources.every })
    .from(snapshots)
    .innerJoin(sources, eq(sources.id, snapshots.sourceId))
    .where(and(holds(table), gt(snapshots.takenAt, sql`now() - interval '1 year'`)))
    .orderBy(asc(snapshots.number));
  const last = copies.at(-1);
  if (!last) return null;
  const { id, name, kind, every } = last;
  const days = copies.map((c) => dayOf(c.at));
  return seldomCopied(every, days) ? { id, name, file: kind === 'file' } : null;
}
