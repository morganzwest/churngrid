import { createHash } from 'node:crypto';
import type { DataMap, Recipe } from '@churngrid/contract';
import type { Tx } from '@churngrid/db';
import { answersOf } from '@churngrid/enrich';
import { newest } from '@churngrid/maps';
import { type Draft, goal, live, readDraft, type Saved } from '@churngrid/settings';

import { asksAbout, asksJev, tablesOf } from './prepared.ts';

export interface State {
  goal: string;
  /** What is saved. A draft of a map is nobody's business but the data map's. */
  map: { number: number; map: DataMap } | null;
  version: Saved<'recipe'> | null;
  draft: Draft<'recipe'> | null;
  /** The draft, or else what is saved. */
  recipe: Recipe | null;
  /** The map was saved after the recipe, so its steps may not be the right ones any more (FR-56). */
  behind: boolean;
  /** Changes whenever the engine would have something else to say about the steps. */
  what: Buffer;
  /** Changes also with every other answer from outside, which only what it says about real rows depends on. */
  seen: Buffer;
}
export async function stateOf(tx: Tx, goalId: string): Promise<State> {
  const { id, question } = await goal(tx, goalId);
  const [saved, version, draft] = [
    await live(tx, id, 'map'),
    await live(tx, id, 'recipe'),
    await readDraft(tx, id, 'recipe'),
  ];
  const recipe = draft?.body ?? version?.body ?? null;
  const tables = saved ? tablesOf(saved.body.map) : [];
  const copies = (await newest(tx)).filter((t) => tables.includes(t.table.id));
  const what = whatOf([
    saved?.body ?? null,
    recipe,
    [question.horizon, copies.map((t) => [t.table.id, t.table.label, t.kept.fingerprint]).sort()],
  ]);
  const answers = [
    asksAbout(recipe) === undefined ? null : await answersOf(tx, 'companies'),
    asksJev(recipe, saved?.body.map).length === 0 ? null : await answersOf(tx, 'jev'),
  ];
  return {
    goal: id,
    map: saved && { number: saved.number, map: saved.body.map },
    version,
    draft,
    recipe,
    behind: saved !== null && version?.mapNumber !== saved.number,
    what,
    seen: whatOf([what.toString('hex'), answers]),
  };
}
const whatOf = (all: unknown[]) => createHash('sha256').update(JSON.stringify(all)).digest();
