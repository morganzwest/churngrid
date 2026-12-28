import type { DataMap, Recipe, Step } from '@churngrid/contract';
import { z } from 'zod';
import { asStep, NewQuestion } from './notes.ts';
import { tablesOf } from './prepared.ts';

type Spellings = Extract<Step, { kind: 'spellings' }>;
type Fix = Spellings['fix'];

/** What a person can change about the steps. */
export const Change = z.union([
  z.strictObject({ step: z.string().max(40), on: z.boolean() }),
  // One spelling: what it becomes, itself when it has to stay as it is, or null for what was suggested
  z.strictObject({
    step: z.string().max(40),
    was: z.string().min(1).max(200),
    becomes: z.string().min(1).max(200).nullable(),
  }),
  // A question about every note, and only a question can be taken out again
  z.strictObject({ add: NewQuestion }),
  z.strictObject({ step: z.string().max(40), remove: z.literal(true) }),
]);
export type Change = z.infer<typeof Change>;

/** These say what happens to every table anyway. There is nothing to switch. */
const ALWAYS = ['dates', 'blanks'];
/** As many as the contract takes in one column, and what a version can hold of all columns together. */
export const MOST = 1000;
const MOST_IN_ALL = 4000;

/** What makes a step the same one in another recipe. Its number does not. */
const sameAs = (step: Step) => {
  const { kind, table, column, over, under } = { table: '', column: '', over: '', under: '', ...step };
  return JSON.stringify([kind, table, column, over, under]);
};

const decided = (fix: Fix) => fix.filter((f) => f.becomes !== f.suggested);

/**
 * One spelling becomes another, and whatever became it goes along, so that nothing is left half way, and comes back
 * with it. If the other had to become this one, the newer decision counts.
 */
function spell(fix: Fix, was: string, now: string | null, before: string | null = null): Fix {
  const its = fix.find((f) => f.was === was);
  const suggested = its?.suggested ?? before;
  const becomes = now ?? suggested;
  const others = fix
    .filter((f) => f.was !== was)
    .map((f) => (f.suggested === was && f.becomes === its?.becomes ? { ...f, becomes: was } : f));
  if (becomes === null) return others;
  if (becomes === was) return [...others, { was, becomes, suggested }];
  const next = others.find((f) => f.was === becomes);
  const back = next?.becomes === was;
  const end = back ? becomes : (next?.becomes ?? becomes);
  return [
    ...others.filter((f) => !back || f !== next).map((f) => (f.becomes === was ? { ...f, becomes: end } : f)),
    { was, becomes: end, suggested },
  ];
}

/** What is suggested now, with everything that a person had decided. */
function fit(before: Fix, suggested: Fix): Fix {
  // Whoever goes along with a spelling must not follow it to one that was kept apart
  const own = decided(before);
  const inOrder = [...own.filter((f) => f.becomes === f.was), ...own.filter((f) => f.becomes !== f.was)];
  const all = inOrder.reduce((fix, { was, becomes, suggested: other }) => {
    // Kept apart from the others, also when it is now the most frequent of them and they would all become it
    const others =
      becomes === was && other
        ? fix.flatMap((f) => {
            if (f.becomes !== was || f.suggested !== was) return [f];
            return f.was === other ? [] : [{ ...f, becomes: other, suggested: other }];
          })
        : fix;
    return spell(others, was, becomes, other);
  }, suggested);
  // If there is no room for all, what a person has decided comes first
  return [...decided(all), ...all.filter((f) => f.becomes === f.suggested)].slice(0, MOST);
}

/** A recipe as it was suggested, before anybody decided about its spellings or asked a question. */
export const undecided = ({ steps }: Recipe): Recipe => ({
  steps: steps
    .filter((s) => s.kind !== 'jev')
    .map((s) =>
      s.kind === 'spellings'
        ? { ...s, fix: s.fix.flatMap((f) => (f.suggested ? [{ ...f, becomes: f.suggested }] : [])) }
        : s,
    ),
});

const lastOf = (steps: Step[]) => Math.max(0, ...steps.map((s) => Number(/^s(\d+)$/.exec(s.id)?.[1] ?? 0)));

/** Null when there is no such step, or nothing of the kind in it. */
export function apply({ steps }: Recipe, change: Change): Recipe | null {
  if ('add' in change) return { steps: [...steps, asStep(change.add, `s${lastOf(steps) + 1}`)] };
  const step = steps.find((s) => s.id === change.step);
  if (!step) return null;
  const put = (next: Step) => ({ steps: steps.map((s) => (s === step ? next : s)) });
  if ('remove' in change) return step.kind === 'jev' ? { steps: steps.filter((s) => s !== step) } : null;
  if ('on' in change) return ALWAYS.includes(step.kind) ? null : put({ ...step, on: change.on });
  return step.kind === 'spellings' ? put({ ...step, fix: spell(step.fix, change.was, change.becomes) }) : null;
}

/**
 * The steps that fit a map, with everything a person had decided before: which are on, spellings they added or kept
 * apart, and questions of their own. A step keeps its number, so whatever refers to it still finds it.
 */
export function merge(before: Recipe, suggested: Recipe, map: DataMap): Recipe {
  const old = new Map(before.steps.map((s) => [sameAs(s), s]));
  let last = lastOf(before.steps);
  const steps = suggested.steps.map((step): Step => {
    const was = old.get(sameAs(step));
    if (!was) return { ...step, id: `s${++last}` };
    const kept = { ...step, id: was.id, on: was.on };
    return kept.kind === 'spellings' && was.kind === 'spellings' ? { ...kept, fix: fit(was.fix, kept.fix) } : kept;
  });
  // The newest copy may have nothing to tidy in a column where a person had decided something
  const used = map.columns.filter((c) => c.use === 'use').map((c) => c.name);
  const own = before.steps.flatMap((s) => {
    if (s.kind !== 'spellings' || !used.includes(s.column) || steps.some((n) => n.id === s.id)) return [];
    const fix = decided(s.fix);
    return fix.length > 0 ? [{ ...s, fix }] : [];
  });
  const clean = steps.findLastIndex((s) => CLEAN.includes(s.kind)) + 1;
  const tables = tablesOf(map);
  const all = [
    ...steps.slice(0, clean),
    ...own,
    ...steps.slice(clean),
    ...before.steps.filter((s) => s.kind === 'jev' && tables.includes(s.table)),
  ];
  // Only what was suggested makes room for the rest
  let room = MOST_IN_ALL - all.reduce((sum, s) => sum + (s.kind === 'spellings' ? decided(s.fix).length : 0), 0);
  return {
    steps: all.map((s) =>
      s.kind === 'spellings' ? { ...s, fix: s.fix.filter((f) => f.becomes !== f.suggested || room-- > 0) } : s,
    ),
  };
}
/** What comes before the spellings, or is one of them. */
const CLEAN = ['dedupe', 'tidy_ids', 'dates', 'spellings'];
