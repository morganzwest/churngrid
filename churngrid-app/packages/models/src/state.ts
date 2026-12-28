import { createHash } from 'node:crypto';
import { schema, sql, type Tx } from '@churngrid/db';
import { answersOf, type Lookups, lookupState } from '@churngrid/enrich';
import { newest } from '@churngrid/maps';
import { asksAbout, asksJev, dayOf, tablesOf } from '@churngrid/recipes';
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
  /** The same for Jev. */
  jev: Lookups | null;
}
/** Who is still being asked. A version that learned from half of the answers would have to be trained again. */
export function asking({ companies, jev }: State): string | undefined {
  const busy = (state: Lookups | null) => state !== null && state !== 'off' && state.asking;
  return busy(companies) ? 'Companies House' : busy(jev) ? 'Jev' : undefined;
}
export async function stateOf(tx: Tx, goalId?: string): Promise<State> {
  const found = await goal(tx, goalId);
  const [question, map, recipe] = [
    await live(tx, found.id, 'question'),
    await live(tx, found.id, 'map'),
    await live(tx, found.id, 'recipe'),
  ];
  const tables = map ? tablesOf(map.body.map) : [];
  const copies = (await newest(tx)).filter((t) => tables.includes(t.table.id));
  const asks = {
    companies: asksAbout(recipe?.body) !== undefined,
    jev: asksJev(recipe?.body, map?.body.map).length > 0,
  };
  const what = [
    found.question.horizon,
    map?.number,
    recipe?.number,
    copies.map((t) => [t.table.id, t.table.label, t.kept.fingerprint]).sort(),
    ...(asks.companies ? [await answersOf(tx, 'companies')] : []),
    ...(asks.jev ? [await answersOf(tx, 'jev')] : []),
  ];
  return {
    goal: found,
    map,
    recipe,
    question: question?.number ?? 0,
    behind: map !== null && recipe?.mapNumber !== map.number,
    what: createHash('sha256').update(JSON.stringify(what)).digest(),
    day: dayOf(new Date()),
    companies: asks.companies ? ((await lookupState(tx, 'companies')) ?? 'off') : null,
    jev: asks.jev ? ((await lookupState(tx, 'jev')) ?? 'off') : null,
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
