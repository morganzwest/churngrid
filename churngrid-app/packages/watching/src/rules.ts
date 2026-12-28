import { type DriftResult, Fault, type Policy, RESTS } from '@churngrid/contract';

const DAY = 86_400_000;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** As in the engine: an older score says little about the day of a contact. */
const STALE = 45;
/** As in the contract. */
const MOST_RUNS = 400;
/**
 * For each contact the newest run up to its day, out of all of them, oldest first. When those are too many, some at even
 * distances: the ones between them are used for the contacts nearby.
 */
export function runsFor<T extends { day: string }>(runs: T[], contacts: string[]): T[] {
  const wanted = new Set<T>();
  for (const day of new Set(contacts)) {
    const run = runs.findLast((r) => r.day <= day);
    if (run && daysBetween(run.day, day) <= STALE) wanted.add(run);
  }
  const some = runs.filter((r) => wanted.has(r));
  if (some.length <= MOST_RUNS) return some;
  return Array.from({ length: MOST_RUNS }, (_, n) => some[Math.round((n * (some.length - 1)) / (MOST_RUNS - 1))] as T);
}

/** What somebody has filled in, or null where that was no number. */
export type RulesForm = { [K in keyof Policy]: Policy[K] extends number ? number | null : Policy[K] };
export function checkedRules({ auto, drift_at, every_days }: RulesForm): Policy {
  // Below that every fact counts as steady
  const score = drift_at !== null && drift_at >= 0.1 && drift_at <= 1;
  const days = Number.isInteger(every_days) && every_days !== null && every_days >= 7 && every_days <= 730;
  if (score && days) return { auto, drift_at, every_days };
  throw new Fault('the-form-has-problems', 'Some of this needs changing.', {
    errors: [
      ...(score ? [] : [{ field: 'drift_at', message: 'Enter a number from 0.1 to 1.' }]),
      ...(days ? [] : [{ field: 'every_days', message: 'Enter whole days, from 7 to 730.' }]),
    ],
  });
}

/** Why a new version is worth training. The version is as old as its training. */
export interface Worth {
  /** Facts whose change score has reached the rule, the most changed first. */
  facts: string[];
  /** In days, when that has reached the rule. */
  age: number | null;
}
export function worthTraining(policy: Policy, age: number, drift: DriftResult | null): Worth | null {
  // What luck alone could do is steady, however large its number is
  const facts = (age < RESTS ? [] : (drift?.facts ?? [])).filter(
    (f) => f.state !== 'steady' && f.change >= policy.drift_at,
  );
  const old = age >= policy.every_days;
  return facts.length > 0 || old ? { facts: facts.map((f) => f.label), age: old ? age : null } : null;
}

const WEEK = 7;
/**
 * Whether the copies of a table come less than once a week, so that nobody can say well when it became known that somebody
 * was leaving. `days` are of the copies, oldest first.
 */
export function seldomCopied(every: 'hour' | 'day' | 'week' | 'hand', days: string[]): boolean {
  if (every !== 'hand') return false;
  const gaps = [...new Set(days)].map((day, i, all) => (i ? daysBetween(all[i - 1] ?? day, day) : 0)).slice(1);
  const middle = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  return middle === undefined || middle > WEEK;
}
