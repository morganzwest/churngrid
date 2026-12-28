import { createHash } from 'node:crypto';
import { schema, sql, type Tx } from '@churngrid/db';
import { companyMark, type Lookups, lookupState } from '@churngrid/enrich';
import { newest } from '@churngrid/maps';
import { asksAbout, dayOf, tablesOf } from '@churngrid/recipes';
import { type Goal, goal, live, type Saved } from '@churngrid/settings';

const { modelVersions } = schema;

/** What a version would be trained with now. Only what is saved counts, and never a draft. */
export interface State {
  goal: Goal;
  map: Saved<'map'> | null;
  recipe: Saved<'recipe'> | null;
  /** The version of the question, for its prediction window. */
  question: number;
  /** The steps are still for an older data map. */
  behind: boolean;
  /** Changes whenever the engine could have something else to say about the data. */
  what: Buffer;
  /** What the facts are worked out as of. */
  day: string;
  /** Null when the recipe does not ask Companies House. */
  companies: Lookups | null;
}
/** Half of the answers are there. A version that learned from those would have to be trained again. */
export const asking = ({ companies }: State) => companies !== null && companies !== 'off' && companies.asking;
export async function stateOf(tx: Tx, goalId?: string): Promise<State> {
  const found = await goal(tx, goalId);
  const [question, map, recipe] = [
    await live(tx, found.id, 'question'),
    await live(tx, found.id, 'map'),
    await live(tx, found.id, 'recipe'),
  ];
  const tables = map ? tablesOf(map.body.map) : [];
  const copies = (await newest(tx)).filter((t) => tables.includes(t.table.id));
  const asks = asksAbout(recipe?.body) !== undefined;
  const what = [
    found.question.horizon,
    map?.number,
    recipe?.number,
    copies.map((t) => [t.table.id, t.table.label, t.kept.fingerprint]).sort(),
    ...(asks ? [await companyMark(tx)] : []),
  ];
  return {
    goal: found,
    map,
    recipe,
    question: question?.number ?? 0,
    behind: map !== null && recipe?.mapNumber !== map.number,
    what: createHash('sha256').update(JSON.stringify(what)).digest(),
    day: dayOf(new Date()),
    companies: asks ? ((await lookupState(tx)) ?? 'off') : null,
  };
}

/** Whoever trains, or puts a version live, takes turns with everybody else who does so for the same question. */
export async function hold(tx: Tx, goalId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${goalId} model`}, 0))`);
}
export async function lastNumber(tx: Tx, goalId: string): Promise<number> {
  const [row] = await tx
    .select({ last: sql<number>`coalesce(max(${modelVersions.number}), 0)` })
    .from(modelVersions)
    .where(sql`${modelVersions.goalId} = ${goalId}`);
  return row?.last ?? 0;
}
