import type { DataMap, Setting } from '@churngrid/contract';
import type { Tx } from '@churngrid/db';
import { type Draft, dropDraft, type Goal, live, readDraft, type Saved } from '@churngrid/settings';
import { fit } from './change.ts';
import { countsOf, withSingle } from './counts.ts';
import { approvedIn, countOthers, discardNames, namesFingerprint, namesTouched } from './names.ts';
import { type Copied, labels } from './tables.ts';
import { type Difference, differences, inWords } from './words.ts';

export interface State {
  version: Saved<'map'> | null;
  draft: Draft<'map'> | null;
  /** The draft, or else what is saved, as it can be used with the tables of today. Null when there is none. */
  map: DataMap | null;
  /** There is one, and its main table has gone. */
  gone: boolean;
}
export async function stateOf(tx: Tx, goalId: string, tables: Copied[]): Promise<State> {
  const [version, draft] = [await live(tx, goalId, 'map'), await readDraft(tx, goalId, 'map')];
  const body: Setting<'map'> | undefined = draft?.body ?? version?.body;
  const now = body ? fit(body.map, tables) : null;
  const map = now && withSingle(now, await countsOf(tx, now, tables));
  return { version, draft, map, gone: body !== undefined && map === null };
}

/** Two versions can differ in nothing but who a name belongs to. */
export const OTHER_NAMES: Difference = { setting: 'Decisions about names', before: 'As they were', after: 'Changed' };
/** What is different from the version in use. */
export async function changedIn(tx: Tx, { id, question }: Goal, { version, map }: State): Promise<Difference[]> {
  if (!version || !map) return [];
  const known = await labels(tx);
  const before = version.body.map;
  const changed = differences(
    inWords(before, question, known, await approvedIn(tx, id, before, version.number)),
    inWords(map, question, known, await approvedIn(tx, id, map)),
  );
  const names = changed.length === 0 && (await namesTouched(tx, id));
  return names && (await namesFingerprint(tx, id, map)) !== version.body.names ? [OTHER_NAMES] : changed;
}
/** A draft that says the same as the version in use is no draft. */
export async function dropSame(tx: Tx, goal: Goal, tables: Copied[]): Promise<void> {
  const state = await stateOf(tx, goal.id, tables);
  if (!state.version || !state.draft || !state.map) return;
  if ((await changedIn(tx, goal, state)).length > 0 || (await countOthers(tx, goal.id, state.map)) > 0) return;
  await dropDraft(tx, goal.id, 'map');
  await discardNames(tx, goal.id);
}
