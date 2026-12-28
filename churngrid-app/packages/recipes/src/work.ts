import { Described, FactsPreview, type Recipe, Shown } from '@churngrid/contract';
import { and, desc, eq, inArray, ne, schema, sql, type Tx } from '@churngrid/db';
import { LOOKUPS, lookups, NOTES, notes, queueWork } from '@churngrid/enrich';
import { matching, copied as recount } from '@churngrid/maps';
import { CannotDo, enqueue, type Handler, type Work } from '@churngrid/queue';
import { dropDraft, holdDraft, keepDraft, mapsOf, save } from '@churngrid/settings';
import { askService, handlers as sourceWork, type Workspace } from '@churngrid/sources';
import { z } from 'zod';
import { inUse } from './in-use.ts';
import { merge } from './merge.ts';
import { allAsks } from './notes.ts';
import { asksAbout, asksJev, dayOf, numbersIn, prepared, tablesOf, type WithEngine } from './prepared.ts';
import { type State, stateOf } from './state.ts';

const { jobs, recipeAnswers } = schema;
const KIND = 'recipe';
/** How many looks of one workspace are worked on or wait. */
const LOOKS = 2;
const ITSELF = { kind: 'system', id: 'system', route: 'Schedule', address: null } as const;
/** The answer about the steps, and the one about every fact. All others are about one step, by its number. */
export const [STEPS, FACTS] = ['steps', 'facts'];

/** `what` is the state that somebody was looking at. Null brings the recipe up to date, whatever it is by then. */
const Refs = z.object({ goal: z.string(), look: z.string(), what: z.string().nullable() });
type Refs = z.infer<typeof Refs>;
const OPEN = ['waiting', 'running'] as const;
const about = ({ goal, look, what }: Refs) =>
  and(
    eq(jobs.kind, KIND),
    sql`${jobs.refs} ->> 'goal' = ${goal} and ${jobs.refs} ->> 'look' = ${look}`,
    sql`${jobs.refs} ->> 'what' is not distinct from ${what}`,
  );
const add = (tx: Tx, tenant: Workspace, refs: Refs) => enqueue(tx, tenant, { kind: KIND, refs });

/** The steps for the newest map, and what the engine says about each. In the transaction of whatever has changed. */
export async function queueUpdate(tx: Tx, tenant: Workspace, goal: string): Promise<void> {
  // The names of clients do not stay longer than somebody can see them
  await tx.delete(recipeAnswers).where(and(eq(recipeAnswers.goalId, goal), ne(recipeAnswers.look, STEPS)));
  const refs = { goal, look: STEPS, what: null };
  // One that is at work may have read what was there before, and one that waits has not
  const [waiting] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(about(refs), eq(jobs.status, 'waiting')))
    .limit(1);
  if (!waiting) await add(tx, tenant, refs);
}
/** After a new copy of a source: what was said about its rows is out of date. */
async function copied(tx: Tx, tenant: Workspace, tables: string[]): Promise<void> {
  for (const { goal, saved } of await mapsOf(tx))
    if (saved && tablesOf(saved).some((t) => tables.includes(t))) await queueUpdate(tx, tenant, goal.id);
}

/** The newest job of its kind, and whether there is still something to wait for. */
async function lastJob(tx: Tx, refs: Refs) {
  const [last] = await tx
    .select({ status: jobs.status, problem: jobs.problem })
    .from(jobs)
    .where(about(refs))
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(1);
  return {
    working: last !== undefined && OPEN.some((s) => s === last.status),
    problem: last?.status === 'failed' ? (last.problem ?? 'It stopped half way.') : null,
  };
}
export const updating = (tx: Tx, goal: string) => lastJob(tx, { goal, look: STEPS, what: null });

/** What the engine said about the steps last, also when something has changed since. */
export async function lastDescribed(tx: Tx, { goal, what }: State) {
  const [row] = await tx
    .select()
    .from(recipeAnswers)
    .where(and(eq(recipeAnswers.goalId, goal), eq(recipeAnswers.look, STEPS)));
  return { steps: row ? Described.parse(row.result).steps : [], fresh: row !== undefined && what.equals(row.what) };
}

/** A look can say something else tomorrow, because its facts are as of today. */
const whatNow = ({ seen }: State) => `${seen.toString('hex')} ${dayOf(new Date())}`;
export interface Look {
  found: unknown;
  working: boolean;
  problem: string | null;
}
/** What the engine shows of one step or of every fact. Asks for it when nobody has, and then there is nothing yet. */
export async function lookAt(tx: Tx, tenant: Workspace, state: State, look: string, again: boolean): Promise<Look> {
  const refs = { goal: state.goal, look, what: whatNow(state) };
  const [known] = await tx
    .select()
    .from(recipeAnswers)
    .where(
      and(
        eq(recipeAnswers.goalId, state.goal),
        eq(recipeAnswers.look, look),
        eq(recipeAnswers.what, state.seen),
        eq(recipeAnswers.day, dayOf(new Date())),
      ),
    );
  if (known) return { found: known.result, working: false, problem: null };
  // Two who ask at the same moment take turns, so that nothing is asked for twice
  await holdDraft(tx, state.goal, 'recipe');
  const last = await lastJob(tx, refs);
  if (last.working || (last.problem && !again)) return { found: null, ...last };
  const open = await tx.$count(
    jobs,
    and(eq(jobs.kind, KIND), inArray(jobs.status, OPEN), sql`${jobs.refs} ->> 'what' is not null`),
  );
  // Whoever still wants it asks again, so nobody can fill the queue with looks
  if (open < LOOKS) await add(tx, tenant, refs);
  return { found: null, working: true, problem: null };
}

async function keep(
  tx: Tx,
  { orgId, workspaceId }: Workspace,
  goalId: string,
  { look, what, day, result }: { look: string; what: Buffer; day: string; result: object },
) {
  const now = { what, day, result };
  await tx
    .insert(recipeAnswers)
    .values({ orgId, workspaceId, goalId, look, ...now })
    .onConflictDoUpdate({
      target: [recipeAnswers.orgId, recipeAnswers.workspaceId, recipeAnswers.goalId, recipeAnswers.look],
      set: now,
    });
}

const recipe = (o: WithEngine): Handler => ({
  async run(work) {
    const { tenant } = work;
    const refs = Refs.parse(work.refs);
    const state = await o.db.withTenant(tenant, (tx) => stateOf(tx, refs.goal));
    if (refs.what === null) return update(o, work, state);
    // Somebody has changed the recipe since, and whoever looks at it asks again
    if (!state.map || !state.recipe || state.behind || whatNow(state) !== refs.what) return {};
    const { map, number: mapNumber } = state.map;
    const data = await prepared(o, tenant, { goal: state.goal, map, mapNumber, recipe: state.recipe });
    const result =
      refs.look === FACTS
        ? FactsPreview.parse(await askEngine(o, work, { do: 'preview', data, records: [] }))
        : Shown.parse(await askEngine(o, work, { do: 'show', data, step: refs.look }));
    return {
      save: async (tx) => {
        await holdDraft(tx, state.goal, 'recipe');
        if ((await stateOf(tx, state.goal)).seen.equals(state.seen))
          await keep(tx, tenant, state.goal, { look: refs.look, what: state.seen, day: data.today, result });
      },
    };
  },
});

async function update(o: WithEngine, work: Work, state: State) {
  const { tenant } = work;
  const { map: saved, version, draft } = state;
  if (!saved) return {};
  const { map, number: mapNumber } = saved;
  const data = await prepared(o, tenant, { goal: state.goal, map, mapNumber, recipe: { steps: [] } });
  let next: { version: Recipe; draft: Recipe | undefined } | undefined;
  if (state.behind || !version) {
    const { steps } = Described.parse(await askEngine(o, work, { do: 'suggest', data }));
    const suggested = { steps: steps.map((s) => s.step) };
    const fitted = (before: Recipe | undefined) => merge(before ?? { steps: [] }, suggested, map);
    next = { version: fitted(version?.body), draft: draft ? fitted(draft.body) : undefined };
    work.progress(50);
  }
  const now = next?.draft ?? next?.version ?? state.recipe;
  if (!now) throw new CannotDo('There is no recipe to describe.');
  const described = Described.parse(await askEngine(o, work, { do: 'describe', data: { ...data, recipe: now } }));
  return {
    save: async (tx: Tx) => {
      await holdDraft(tx, state.goal, 'recipe');
      const today = await stateOf(tx, state.goal);
      const same =
        today.what.equals(state.what) &&
        today.map?.number === saved.number &&
        today.version?.number === version?.number &&
        today.draft?.changedAt.getTime() === draft?.changedAt.getTime();
      // Something was saved, changed or copied while the engine was at work
      if (!same) return queueUpdate(tx, tenant, state.goal);
      if (next) {
        // Nobody asked for this version. Whoever changed something first may not be who saved the map
        await save(tx, { ...tenant, actor: ITSELF }, state.goal, 'recipe', {
          body: next.version,
          note: version ? `Updated for data map v${saved.number}` : 'Suggested steps',
          mapNumber: saved.number,
        });
        // Still the draft of whoever began it
        const actor = draft && { ...tenant.actor, id: draft.person };
        if (next.draft && actor && JSON.stringify(next.draft) !== JSON.stringify(next.version))
          await keepDraft(tx, { ...tenant, actor }, state.goal, 'recipe', next.draft);
        else await dropDraft(tx, state.goal, 'recipe');
      }
      const now = next ? await stateOf(tx, state.goal) : today;
      await keep(tx, tenant, state.goal, { look: STEPS, what: now.what, day: data.today, result: described });
      // A new copy, a new map or a switch: each can bring companies or notes that nobody has asked about yet
      await askOutside(tx, tenant);
    },
  };
}

/** Queues the questions to services outside, if any recipe in use has some. */
export async function askOutside(tx: Tx, tenant: Workspace): Promise<void> {
  const { companies, jev } = await tablesAsked(tx);
  if (companies.length > 0) await queueWork(tx, tenant, 'companies');
  if (jev.length > 0) await queueWork(tx, tenant, 'jev');
}
/** The tables that they are about. */
async function tablesAsked(tx: Tx) {
  const uses = await inUse(tx);
  return {
    companies: uses.flatMap(({ map, recipe }) => (asksAbout(recipe) === undefined ? [] : [map.main])),
    jev: uses.flatMap(({ map, recipe }) => asksJev(recipe, map).map((s) => s.table)),
  };
}

/** The company numbers that any recipe looks at. */
async function wanted(o: WithEngine, tenant: Workspace): Promise<Set<string>> {
  const uses = await o.db.withTenant(tenant, inUse);
  const asked = uses.flatMap(({ map, recipe }) => {
    const column = asksAbout(recipe);
    return column === undefined ? [] : [{ map, column }];
  });
  const found = new Set<string>();
  // A draft and what is saved mostly look at the same column of the same table
  for (const { map, column } of new Map(asked.map((a) => [JSON.stringify(a), a])).values())
    try {
      for (const number of await numbersIn(o, tenant, map, column)) found.add(number);
    } catch (error) {
      // The map does not fit its tables any more. It is asked again once somebody has saved another
      if (!(error instanceof CannotDo)) throw error;
    }
  return found;
}

const askEngine = (o: WithEngine, work: Work, input: object) =>
  askService(o.engine, o.tokens, work, { for: 'engine', kind: 'prepare' }, input, () => {});

/** What a part that builds on this one does when facts from these tables have changed, in the same transaction. */
export type Copied = (tx: Tx, tenant: Workspace, tables: string[]) => Promise<void>;
/** What follows from other rows in some tables. */
export const followed =
  (next: Copied): Copied =>
  async (tx, tenant, tables) => {
    await recount(tx, tenant, tables);
    await copied(tx, tenant, tables);
    // The version that is live may ask what the newest recipe does not
    await askOutside(tx, tenant);
    await next(tx, tenant, tables);
  };
/** Everything the worker can do. What follows from a new copy goes from one part to the next. */
export const allWork = (o: WithEngine, next: Copied = async () => {}): Record<string, Handler> => ({
  ...sourceWork(o, followed(next)),
  ...matching(o),
  [KIND]: recipe(o),
  [LOOKUPS]: lookups(
    o,
    (tenant) => wanted(o, tenant),
    async (tx, tenant) => next(tx, tenant, (await tablesAsked(tx)).companies),
  ),
  [NOTES]: notes(
    o,
    (tenant) => allAsks(o, tenant),
    async (tx, tenant) => next(tx, tenant, (await tablesAsked(tx)).jev),
  ),
});
