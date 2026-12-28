import type { ActionKind, ActionOutcome, Bands, DataMap, Value } from '@churngrid/contract';
import { counts, isReal, monthsOn, renewal } from './renewals.ts';
import { bandOf, cut } from './words.ts';

/** Something that happened to one record on one day, or that is to come (FR-147). */
export type TimelineEvent = { day: string } & (
  | { kind: 'row'; table: string; values: { column: string; value: Value }[]; more: number }
  /** The last score of the day. `since` is the first of several days in a row that all said the same. */
  | { kind: 'score'; chance: number; version: number; since: string; days: number }
  | {
      kind: 'action';
      action: ActionKind;
      note: string;
      person: string;
      /** Null as long as it is open. Then the day is the one that it is due on. */
      outcome: ActionOutcome | null;
    }
  | { kind: 'contract'; what: 'started' | 'renewed' | 'renews' | 'left' | 'leaves' }
);
export interface TimelineTable {
  table: string;
  name: string;
  byName: boolean;
  /** Only the newest rows are here, because there are very many. */
  cut: boolean;
  /** Rows without a day of their own, which are not shown. */
  blank: number;
}
export interface Timeline {
  today: string;
  /** Newest first, up to today. */
  past: TimelineEvent[];
  /** What is late or still to come, soonest first. */
  coming: TimelineEvent[];
  /** Every day that has a score, oldest first. */
  scores: { day: string; chance: number; version: number }[];
  tables: TimelineTable[];
  /** Joined tables that have no date, so nothing of theirs can be shown here. */
  undated: string[];
  /** The rows are kept for the last run only, and this record may not have been in it. */
  rowsKept: boolean;
}
interface Told {
  today: string;
  bands: Bands;
  scores: Timeline['scores'];
  actions: {
    kind: ActionKind;
    note: string;
    owner: string;
    due: string;
    doneOn: string | null;
    outcome: ActionOutcome | null;
  }[];
  /** What the sources said when it was scored last. */
  kept: {
    map: Pick<DataMap, 'start' | 'term' | 'outcome' | 'joins'>;
    main: Record<string, Value>;
    tables: { table: string; name: string; columns: string[]; rows: Value[][]; cut: boolean }[];
  } | null;
}

const dayIn = (value: Value | undefined) => /^\d{4}-\d{2}-\d{2}/.exec(typeof value === 'string' ? value : '')?.[0];
const percent = (chance: number) => Math.round(chance * 100);
/** Many contracts run from month to month, and a line for each would hide everything else. */
const LONG = 3;
/** There may be a whole email in a column. The related rows have all of it. */
const TEXT = 200;
/** Columns of one row. The rest are only counted, because a year of a wide table would be far too much to send. */
const VALUES = 6;

export function timelineOf({ today, bands, scores, actions, kept }: Told): Timeline {
  const all: TimelineEvent[] = [];
  const tables: TimelineTable[] = [];
  const undated: string[] = [];
  for (const { table, name, columns, rows, cut: some } of kept?.tables ?? []) {
    const join = kept?.map.joins.find((j) => j.table === table);
    const at = columns.indexOf(join?.date ?? '');
    if (!join || at < 0) {
      undated.push(name);
      continue;
    }
    let blank = 0;
    for (const row of rows) {
      const day = dayIn(row[at]);
      if (!day) {
        blank += 1;
        continue;
      }
      const values = columns.flatMap((column, i) => {
        const value = row[i] ?? null;
        // Whose it is and when are said already
        if (i === at || column === join.column || value === null || value === '') return [];
        return [{ column, value: typeof value === 'string' ? cut(value, TEXT) : value }];
      });
      all.push({ day, kind: 'row', table, values: values.slice(0, VALUES), more: Math.max(0, values.length - VALUES) });
    }
    tables.push({ table, name, byName: join.by === 'name', cut: some, blank });
  }
  for (const a of actions)
    all.push({
      day: a.doneOn ?? a.due,
      kind: 'action',
      action: a.kind,
      note: a.note,
      person: a.owner,
      outcome: a.outcome,
    });
  if (kept) all.push(...contractOf(kept.map, kept.main, today));
  const open = (e: TimelineEvent) => e.kind === 'action' && e.outcome === null;
  const toCome = (e: TimelineEvent) => e.day > today || open(e) || (e.kind === 'contract' && e.what === 'renews');
  const other = all.filter((e) => !toCome(e));
  return {
    today,
    // The newest first. A score comes after what else happened on that day, because it may have used it
    past: [...folded(scores, bands, other.map((e) => e.day).sort()), ...other]
      .map((event, i) => ({ event, i }))
      .sort((a, b) => (a.event.day < b.event.day ? 1 : a.event.day > b.event.day ? -1 : a.i - b.i))
      .map(({ event }) => event),
    coming: all.filter(toCome).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)),
    scores,
    tables,
    undated,
    rowsKept: kept !== null,
  };
}

/** One line for days in a row that say the same, as long as nothing else happened and it is the same month. */
function folded(scores: Timeline['scores'], bands: Bands, busy: string[]): TimelineEvent[] {
  const out: Extract<TimelineEvent, { kind: 'score' }>[] = [];
  // Of the days on which something else happened, how many are over
  let over = 0;
  for (const { day, chance, version } of scores) {
    const last = out.at(-1);
    const before = over;
    while ((busy[over] ?? '9999') <= day) over += 1;
    if (
      last &&
      over === before &&
      last.version === version &&
      percent(last.chance) === percent(chance) &&
      bandOf(last.chance, bands) === bandOf(chance, bands) &&
      last.day.slice(0, 7) === day.slice(0, 7)
    ) {
      last.day = day;
      last.chance = chance;
      last.days += 1;
    } else out.push({ kind: 'score', day, chance, version, since: day, days: 1 });
  }
  return out;
}

function contractOf(map: NonNullable<Told['kept']>['map'], main: Record<string, Value>, today: string) {
  const out: TimelineEvent[] = [];
  const say = (day: string, what: Extract<TimelineEvent, { kind: 'contract' }>['what']) =>
    out.push({ kind: 'contract', day, what });
  const over = map.outcome.kind === 'date' ? dayIn(main[map.outcome.column]) : undefined;
  if (over && isReal(over)) say(over, over <= today ? 'left' : 'leaves');
  const start = map.start ? dayIn(main[map.start]) : undefined;
  if (!start || !isReal(start)) return out;
  if (start <= today) say(start, 'started');
  const term = map.term ? Math.round(Number(main[map.term] ?? 0)) : 0;
  if (!counts(start, term)) return out;
  const before = (day: string) => !over || day < over;
  if (term >= LONG)
    for (let times = 1; times < 2400; times++) {
      const day = monthsOn(start, times * term);
      if (day >= today || !before(day)) break;
      say(day, 'renewed');
    }
  const next = renewal(start, term, today);
  if (next && before(next)) say(next, 'renews');
  return out;
}
