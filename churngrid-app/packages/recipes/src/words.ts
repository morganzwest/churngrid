import type { Recipe, Step } from '@churngrid/contract';
import type { Line } from '@churngrid/settings';

/** monthly_fee and monthlyFee both read as Monthly fee. */
function label(name: string): string {
  const plain = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return plain.charAt(0).toUpperCase() + plain.slice(1) || name;
}
const small = (name: string) => label(name).toLowerCase();

/** The same as the engine calls it. Without its tables nobody can ask the engine about an old version. */
export function titleOf(step: Step, tables: Map<string, string>): string {
  const table = 'table' in step ? (tables.get(step.table) ?? 'A table that has gone') : '';
  switch (step.kind) {
    case 'dedupe':
      return 'Remove repeated records';
    case 'tidy_ids':
      return 'Tidy IDs before matching';
    case 'dates':
      return 'Read dates in every format';
    case 'spellings':
      return `Tidy spellings in ${small(step.column)}`;
    case 'blanks':
      return 'Mark blanks as unknown';
    case 'join':
      return `Join ${table}`;
    case 'tenure':
      return 'Time since the start';
    case 'renewal':
      return 'Months to renewal';
    case 'ratio':
      return `${label(step.over)} per ${oneOf(step.under)}`;
    case 'late':
      return `Average days late on ${table.toLowerCase()}`;
    case 'count':
      return `${table} in the last ${step.days} days`;
    case 'trend':
      return `Change in ${table.toLowerCase()}`;
    case 'since':
      return `Days since last ${singular(table.toLowerCase())}`;
    case 'mean':
      return `Average ${small(step.column)} in ${table.toLowerCase()}`;
    case 'lookup':
      return label(step.column);
    case 'companies':
      return 'Company age and overdue accounts';
    case 'jev':
      return step.name;
  }
}
const singular = (words: string) => words.replace(/([a-rt-z])s$/, '$1');
function oneOf(name: string): string {
  const [found] = /employee|seat|user|licen[cs]e/i.exec(name) ?? [];
  if (found) return found.toLowerCase();
  return /staff|headcount/i.test(name) ? 'employee' : singular(small(name));
}

/** What one of the two has no line for. */
export const absent = (setting: string) => (/: “.*”$/s.test(setting) ? 'Not merged' : 'Not there');

/** Each step, and each spelling, on a line of its own, so that two recipes can be laid side by side (FR-102). */
export function inWords({ steps }: Recipe, map: number | null, tables: Map<string, string>): Line[] {
  const lines = steps.flatMap((step): Line[] => {
    const title = titleOf(step, tables);
    // Only a detail does not say which table it is from
    const from = step.kind === 'lookup' ? `, from ${tables.get(step.table) ?? 'a table that has gone'}` : '';
    // Two questions can have the same name
    const asked = step.kind === 'jev' ? `: ${[step.question, ...step.choices].join(' / ')}` : '';
    return [
      { setting: `${title}${from}`, value: `${step.on ? 'On' : 'Off'}${asked}` },
      ...(step.kind === 'spellings'
        ? step.fix.map(({ was, becomes }) => ({
            setting: `${label(step.column)}: “${was}”`,
            value: was === becomes ? 'Stays as it is' : `Becomes “${becomes}”`,
          }))
        : []),
      ...(step.kind === 'late' && step.status
        ? [{ setting: `${title}: paid without a day`, value: `Left out, by ${small(step.status)}` }]
        : []),
    ];
  });
  return [{ setting: 'Data map', value: map === null ? null : `v${map}` }, ...lines];
}
