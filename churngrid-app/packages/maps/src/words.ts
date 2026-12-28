import type { ColumnUse, DataMap, Question } from '@churngrid/contract';

/** One line of a map in plain words, so that two maps can be laid side by side (FR-102). */
export interface Line {
  setting: string;
  value: string | null;
}
export interface Difference {
  setting: string;
  before: string | null;
  after: string | null;
}
const USES: Record<ColumnUse, string> = {
  role: 'Used above',
  use: 'Used',
  show: 'Shown only',
  after: 'Left out: known afterwards',
  overwritten: 'Left out: gets overwritten',
};

/**
 * With the words of the page. `labels` are the names of the tables, and `approved` how many names of each are linked to
 * a record. A table that is not in it had its names deleted.
 */
export function inWords(
  map: DataMap,
  { noun, nouns }: Question,
  labels: Map<string, string>,
  approved: Map<string, number>,
): Line[] {
  const label = (table: string) => labels.get(table) ?? 'A table that has gone';
  const { outcome } = map;
  const names = (table: string) => {
    const n = approved.get(table);
    return n === undefined
      ? 'by name, with approvals that were deleted together with their source'
      : `by name, ${n.toLocaleString('en-GB')} approved`;
  };
  const dates = ({ date, single }: DataMap['joins'][number]) =>
    date
      ? `Dated by ${date}`
      : single
        ? `No dates, one row for each ${noun}`
        : `No dates, several rows for some ${nouns}: shown, not used`;
  return [
    { setting: `Table with one row for each ${noun}`, value: label(map.main) },
    { setting: 'ID', value: map.id },
    { setting: 'Name', value: map.name },
    { setting: 'Account manager', value: map.owner },
    { setting: 'Outcome column', value: `${outcome.column}, ${outcome.kind === 'date' ? 'a date' : 'yes or no'}` },
    ...(outcome.kind === 'yes_no' ? [{ setting: 'Date of each row', value: outcome.at }] : []),
    { setting: 'Start date', value: map.start },
    { setting: 'Contract length in months', value: map.term },
    { setting: 'Amount each month', value: map.money },
    ...map.joins.map((j) => ({
      setting: `Join: ${label(j.table)}`,
      value: j.on
        ? `${j.column} matched to ${j.main}${j.by === 'name' ? `, ${names(j.table)}` : ''}. ${dates(j)}`
        : 'Off',
    })),
    ...map.columns.map((c) => ({ setting: `Column: ${c.name}`, value: USES[c.use] })),
  ];
}

export function differences(before: Line[], after: Line[]): Difference[] {
  const value = (lines: Line[], setting: string) => lines.find((l) => l.setting === setting)?.value ?? null;
  return (
    [...new Set([...after, ...before].map((l) => l.setting))]
      .map((setting) => ({ setting, before: value(before, setting), after: value(after, setting) }))
      // A column that gets a part of its own, or loses it, is on another line already
      .filter((d) => d.before !== d.after && ![d.before, d.after].includes(USES.role))
  );
}
