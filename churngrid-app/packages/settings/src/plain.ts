import { asks, percent, type Setting } from '@churngrid/contract';

/** One line of a setting in plain words, so that two versions can be laid side by side (FR-102). */
export interface Line {
  setting: string;
  value: string | null;
}
export interface Difference {
  setting: string;
  before: string | null;
  after: string | null;
}
/** Every line that the two do not share, in the order of the newer one. */
export function differ(before: Line[], after: Line[]): Difference[] {
  const value = (lines: Line[], setting: string) => lines.find((l) => l.setting === setting)?.value ?? null;
  return [...new Set([...after, ...before].map((l) => l.setting))]
    .map((setting) => ({ setting, before: value(before, setting), after: value(after, setting) }))
    .filter((d) => d.before !== d.after);
}

/** Settings that a person writes as a whole, without a draft. A data map and a recipe have pages of their own. */
export const WHOLE = ['question', 'bands', 'policy'] as const;
export type Whole = (typeof WHOLE)[number];
const months = (n: number) => `${n} ${n === 1 ? 'month' : 'months'}`;
export const LINES: { [K in Whole]: (body: Setting<K>) => Line[] } = {
  question: (q) => [
    { setting: 'Name', value: q.name },
    { setting: 'Question', value: asks(q) },
    { setting: 'One record is called', value: q.noun },
    { setting: 'Several are called', value: q.nouns },
    { setting: 'What may happen', value: q.will },
    { setting: 'When it has happened', value: q.past },
    { setting: 'When it has not', value: q.stay },
    { setting: 'Looks ahead', value: `${q.horizon} days` },
    { setting: 'Months counted where no contract length is known', value: months(q.value_months) },
  ],
  bands: (b) => [
    { setting: 'High risk from', value: percent(b.high) },
    { setting: 'Medium risk from', value: percent(b.medium) },
  ],
  policy: (p) => [
    { setting: 'Train by itself', value: p.auto ? 'Yes' : 'No' },
    { setting: 'Change in the data that is too much', value: p.drift_at.toFixed(2) },
    { setting: 'Days between versions', value: String(p.every_days) },
  ],
};

type Question = Setting<'question'>;
/** What was changed about a question, for the list of its versions. Null when nothing was. */
export function noteOn(before: Question, after: Question): string | null {
  const changed = (Object.keys(after) as (keyof Question)[]).filter((k) => before[k] !== after[k]);
  if (changed.length === 0) return null;
  const said = [
    ...(changed.includes('horizon') ? [`Looks ${after.horizon} days ahead instead of ${before.horizon}`] : []),
    ...(changed.includes('name') ? [`Called “${after.name}” instead of “${before.name}”`] : []),
    ...(changed.includes('value_months')
      ? [`Counts ${months(after.value_months)} instead of ${before.value_months}`]
      : []),
  ];
  return said.length === changed.length ? said.join('. ') : [...said, 'Wording changed'].join('. ');
}
