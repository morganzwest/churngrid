import type { ColumnType, DataMap, Question, Refusal } from '@churngrid/contract';
import type { Every } from '@churngrid/sources';
import { type Lean, weightOf } from './leaning.ts';

const DAY = 86_400_000;
/** Days without a copy before it is late. One that is copied by hand has no time of its own, so only much later. */
const LATE: Record<Every, number> = { hour: 1, day: 2, week: 9, hand: 45 };
/** A table that people write in regularly has something new within this time (FR-148). */
const STILL = 45;

export interface HealthSource {
  id: string;
  /** `file` for one that somebody uploads. Anything else can be asked for a newer copy. */
  kind: string;
  name: string;
  status: 'syncing' | 'ok' | 'failed' | 'changed';
  problem: Refusal | null;
  syncedAt: Date | null;
  every: Every;
}
export interface HealthTable {
  id: string;
  label: string;
  source: string;
  rows: number;
  columns: { name: string; type: ColumnType; blank: number; last?: string | null | undefined }[];
  /** Values that did not fit the type of their column, and are blank here. */
  misfits: { column: string; count: number }[];
  /** Rows that were left out because their ID is nearly that of an erased record (FR-176). */
  alike: number;
}
export interface Joined {
  rows: number;
  found: number;
  /** Names that wait for a person. Null when the rows are matched by ID. */
  waiting: number | null;
  /** Of the rows that are not found, how many would be if the recipe tidied IDs. */
  untidy?: number;
  /** For a version that is live: how the newest settings do. They find nothing in a table that they do not use. */
  newest?: { found: number | null; waiting: number | null } | undefined;
}
/** What was seen in the rows of the main table, each record once. */
export interface Seen {
  active: number;
  /** For each column with gaps, whoever is active and has nothing in it. */
  blank: Map<string, string[]>;
  repeated: string[];
}
export interface Lost {
  label: string;
  column: string | null;
  /** Where that is put right. */
  page: 'map' | 'recipe' | 'train';
  /** The live version needs it too. */
  stops: boolean;
}
export interface Looked {
  now: Date;
  question: Pick<Question, 'noun' | 'nouns'>;
  /** Null when its main table has gone. */
  map: DataMap | null;
  /** The number of the map. */
  number: number;
  /** Its ID or outcome has gone, so nothing can be said about certain records. */
  guessed: boolean;
  /** Repeated records become one, or only with the newest recipe. */
  dedupes: boolean | 'newest';
  /** Only what the map uses, the main table first. */
  tables: HealthTable[];
  /** What it uses and is no longer there, without a column a whole table. */
  lost: Lost[];
  sources: HealthSource[];
  joined: Map<string, Joined>;
  /** Null when the main table is too large to look at each row while somebody waits. */
  seen: Seen | null;
  leans: Lean[];
}

export interface Problem {
  kind: 'gone' | 'stopped' | 'late' | 'unmatched' | 'blank' | 'unread' | 'repeated' | 'left out';
  title: string;
  /** What it means, and what to do about it. */
  text: string;
  /** Of all that the scores lean on, how much depends on it, between 0 and 1. */
  weight: number;
  /** The weight, times the share of records or rows that are affected. The order goes by it. */
  score: number;
  help: 'most' | 'some' | 'little';
  /** Where it is put right, inside the workspace, and what the button says. */
  page: string;
  button: string;
  /** For the list of the records concerned. Null when it is about all of them, or about rows of nobody. */
  list: { column: string | null; map: number } | null;
}

const number = (n: number) => n.toLocaleString('en-GB');
const some = (n: number, what: string) => `${number(n)} ${what}${n === 1 ? '' : 's'}`;
const day = (at: Date | string) =>
  new Date(at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: typeof at === 'string' ? 'UTC' : 'Europe/London',
  });
const days = (from: number, to: Date) => Math.floor((to.getTime() - from) / DAY);
const HOLDS: Partial<Record<ColumnType, string>> = { date: 'dates', number: 'numbers', yes_no: 'yes or no' };
const OPEN = { map: 'Open the data map', recipe: 'Open the recipe', train: 'Open Train' };
const NEWER = 'Open the source and press “Sync now”.';
const OFTEN: Record<Every, string> = {
  hour: `It should sync every hour. ${NEWER}`,
  day: `It should sync every day. ${NEWER}`,
  week: `It should sync every week. ${NEWER}`,
  hand: `It is only copied by hand. ${NEWER}`,
};

export const isLate = ({ syncedAt, every }: HealthSource, now: Date): boolean =>
  syncedAt !== null && days(syncedAt.getTime(), now) >= LATE[every];
/** Columns of the main table that facts are made from. */
export const lookedAt = (map: DataMap, leans: Lean[]): string[] => {
  const used = map.columns.filter((c) => c.use === 'use').map((c) => c.name);
  const others = leans.flatMap((l) => l.from).filter((f) => f.table === map.main);
  const all = [...used, map.start, map.term, map.money, ...others.map((f) => f.column)];
  return [...new Set(all.filter((c) => c !== null && map.columns.some((known) => known.name === c)))] as string[];
};

/** The most useful fix first. Said of two data maps, a problem is listed once. */
export const inOrder = (problems: Problem[]): Problem[] =>
  problems
    .filter((p, n) => problems.findIndex((other) => other.title === p.title) === n)
    .sort((a, b) => b.score - a.score || b.weight - a.weight);

/** Everything that is wrong with the data that one data map uses (FR-148). */
export function problemsOf(o: Looked): Problem[] {
  const { map, question, leans, seen, now } = o;
  const { noun, nouns } = question;
  const out: Problem[] = [];
  /** `share` is how many of the records, or of the rows, are affected. */
  const add = (p: Omit<Problem, 'score' | 'help' | 'list'> & { share: number; list?: Problem['list'] }) => {
    const { share, list = null, ...problem } = p;
    const score = p.weight * Math.min(1, share);
    out.push({ ...problem, list, score, help: score >= 0.05 ? 'most' : score >= 0.004 ? 'some' : 'little' });
  };
  for (const { label, column, page, stops } of o.lost)
    add({
      ...{ kind: 'gone', weight: 1, share: 1, page, button: OPEN[page] },
      title: column === null ? `${label} is no longer here` : `“${column}” is no longer in ${label}`,
      text:
        page === 'train'
          ? 'The version that is live learned from it and can score nobody without it. The newest settings do without, so train another version with them.'
          : `${page === 'map' ? 'The data map' : 'A step of the recipe'} uses it. ${
              stops ? 'Nobody can be scored' : 'No version can be trained'
            } until somebody ${page === 'map' ? 'chooses something else there' : 'changes that step'}${
              stops ? ', saves it and trains another version' : ' and saves it'
            }.`,
    });
  const [main] = o.tables;
  if (!map || !main) return out;
  const all = (n: number) => `${number(n)} ${n === 1 ? noun : nouns}`;
  const sourceOf = (table: HealthTable) => o.sources.find((s) => s.id === table.source);

  const ill = new Set<string>();
  for (const source of o.sources) {
    const { id, name, status, problem, syncedAt, every } = source;
    const theirs = o.tables.filter((t) => t.source === id);
    const weights = theirs.reduce((sum, t) => sum + weightOf(leans, t.id), 0);
    const base = { weight: Math.min(1, weights), share: 1, page: `sources/${id}` };
    const old = syncedAt ? ` ChurnGrid uses the copy from ${day(syncedAt)}.` : '';
    if (status === 'changed')
      add({
        ...{ ...base, kind: 'stopped', button: 'See what changed' },
        title: `${name} has stopped`,
        text: `Its columns have changed, and somebody has to say what happened to them.${old}`,
      });
    else if (status === 'failed')
      add({
        ...{ ...base, kind: 'stopped', button: 'Open the source' },
        title: `The last sync of ${name} failed`,
        text: `${problem ? `${problem.title.replace(/\.$/, '')}.` : 'Its page says why.'}${old}`,
      });
    else if (syncedAt && isLate(source, now))
      add({
        ...{ ...base, kind: 'late', button: 'Open the source' },
        title: `${name} was last copied ${some(days(syncedAt.getTime(), now), 'day')} ago`,
        text: source.kind === 'file' ? 'Replace the file with a newer one.' : OFTEN[every],
      });
    else continue;
    ill.add(id);
  }

  for (const join of map.joins.filter((j) => j.on)) {
    const table = o.tables.find((t) => t.id === join.table);
    const count = o.joined.get(join.table);
    if (!table) continue;
    const { label, rows } = table;
    const weight = weightOf(leans, table.id);
    const toSource = { page: `sources/${table.source}`, button: 'Open the source' };
    const lacking = count ? count.rows - count.found : 0;
    const base = { kind: 'unmatched', weight, share: lacking / Math.max(1, rows), page: 'map' } as const;
    const newest = count?.newest;
    const decided = newest ? (count.waiting ?? 0) - (newest.waiting ?? 0) : 0;
    const toTrain = { ...base, page: 'train', button: OPEN.train };
    const lack = `${some(lacking, 'row')} in ${label} ${lacking === 1 ? 'has' : 'have'} no ${noun}`;
    if (decided > 0)
      add({
        ...toTrain,
        title: `The live version does not know ${some(decided, 'name')} in ${label}`,
        text: 'Somebody has decided about them since it was trained. Train another version with the newest data map.',
      });
    // Of those that still wait, the newest data map says so itself
    else if (count?.waiting && !newest)
      add({
        ...{ ...base, button: OPEN.map },
        title: `${some(count.waiting, 'name')} in ${label} ${count.waiting === 1 ? 'waits' : 'wait'} for approval`,
        text: 'Their rows are left out until somebody approves them. Press “Review matches” beside this table.',
      });
    else if (count && !count.waiting && lacking > 0 && newest && (newest.found === null || newest.found > count.found))
      add({
        ...toTrain,
        title: lack,
        text: `The version that is live leaves them out. The newest settings ${
          newest.found === null ? 'do without this table' : 'find more of them'
        }, so train another version with them.`,
      });
    else if (count && !count.waiting && lacking > 0 && count.untidy)
      add({
        ...{ ...base, page: 'recipe', button: OPEN.recipe },
        title: lack,
        text: `${number(count.untidy)} of them would be found. Switch on “Tidy IDs before matching” in the recipe.`,
      });
    else if (count && !count.waiting && lacking > 0)
      add({
        ...{ ...base, button: OPEN.map },
        title: lack,
        text:
          count.waiting === null
            ? `“${join.column}” is blank there, is not in “${join.main}” of ${main.label}, or belongs to more than one ${noun}. Correct it where the data is kept, or choose another column.`
            : `“${join.column}” is blank there, is like the name of no ${noun}, or somebody decided that it is none of them.`,
      });
    const date = table.columns.find((c) => c.name === join.date);
    // Whatever is wrong with its source says so already
    if (date?.last && !ill.has(table.source) && days(Date.parse(date.last), now) > STILL)
      add({
        ...{ kind: 'late', weight, share: 1, ...toSource },
        title: `Nothing new in ${label} since ${day(date.last)}`,
        text: `Check that newer rows still reach this source. Without them, healthy ${nouns} can look quiet.`,
      });
    const undated = (date?.blank ?? 0) - (table.misfits.find((m) => m.column === join.date)?.count ?? 0);
    if (date && undated > 0)
      add({
        ...{ kind: 'blank', weight, share: undated / rows, ...toSource },
        title: `“${date.name}” is blank on ${some(undated, 'row')} of ${label}`,
        text: 'Nobody can say when they happened, so they are left out. Fill it in where the data is kept.',
      });
    for (const { column, count } of table.misfits) {
      const weight = weightOf(leans, table.id, column);
      if (weight > 0 || column === join.date)
        add({
          ...unread(table, column, count),
          ...{ weight: column === join.date ? weightOf(leans, table.id) : weight, share: count / rows, ...toSource },
        });
    }
  }

  for (const { label, alike } of o.tables)
    if (alike > 0)
      add({
        ...{ kind: 'left out', weight: 0, share: 1, page: 'privacy', button: 'Open Privacy' },
        title: `${some(alike, 'row')} of ${label} ${alike === 1 ? 'was' : 'were'} left out`,
        text: 'The ID is nearly that of a record that was erased. If it is the same one, delete it in the source. If it is somebody else, an Owner or Admin can let it in.',
      });

  if (o.guessed) return out;
  const toSource = { page: `sources/${main.source}`, button: 'Open the source' };
  const nobody = main.columns.find((c) => c.name === map.id)?.blank ?? 0;
  if (nobody > 0)
    add({
      ...{ kind: 'blank', weight: 1, share: nobody / main.rows, ...toSource },
      title: `“${map.id}” is blank on ${some(nobody, 'row')} of ${main.label}`,
      text: `Nobody can say which ${noun} they are about, so they are left out. Fill it in where the data is kept.`,
    });
  const misfits = (column: string | null) => main.misfits.find((m) => m.column === column)?.count ?? 0;
  const { outcome } = map;
  for (const column of [outcome.column, outcome.at])
    if (column !== null && misfits(column) > 0) {
      const { text, ...what } = unread(main, column, misfits(column));
      add({
        ...{ ...what, weight: 1, share: misfits(column) / main.rows, ...toSource },
        text: column === outcome.column ? `${text} Whoever it is about seems to be active still.` : text,
      });
    }
  const filled =
    sourceOf(main)?.kind === 'file'
      ? 'Fill it in, then replace the file.'
      : 'Fill it in where the data is kept, then sync.';
  for (const column of lookedAt(map, leans)) {
    const blank = seen
      ? (seen.blank.get(column)?.length ?? 0)
      : (main.columns.find((c) => c.name === column)?.blank ?? 0);
    if (blank === 0) continue;
    const without = seen ? all(blank) : some(blank, 'row');
    const base = {
      ...{ weight: weightOf(leans, main.id, column), share: blank / Math.max(1, seen?.active ?? main.rows) },
      ...(seen ? { ...toSource, button: 'See which', list: { column, map: o.number } } : toSource),
    };
    if (misfits(column) > 0) {
      const { text, ...what } = unread(main, column, misfits(column));
      const has = blank === 1 ? 'has' : 'have';
      add({ ...base, ...what, text: `${text} With what was blank already, ${without} ${has} nothing there.` });
    } else
      add({
        ...{ ...base, kind: 'blank' },
        title: `“${column}” is blank ${seen ? 'for' : 'on'} ${without}`,
        text: `${filled} ChurnGrid never invents a value.`,
      });
  }
  const repeated = seen?.repeated.length ?? 0;
  if (repeated > 0)
    add({
      ...{ kind: 'repeated', button: 'See which', share: repeated / Math.max(1, main.rows) },
      list: { column: null, map: o.number },
      title: `${all(repeated)} ${repeated === 1 ? 'appears' : 'appear'} more than once`,
      ...(o.dedupes === true
        ? {
            ...{ weight: 0, page: toSource.page },
            text: `ChurnGrid keeps the ${map.start ? 'row with the latest start' : 'most complete row'} of each, so scores are not affected. Tidy the source when you can.`,
          }
        : {
            ...{ weight: 1, page: o.dedupes ? 'train' : 'recipe' },
            text: `ChurnGrid keeps the last row of each, which may be an old one. ${
              o.dedupes
                ? 'The newest recipe removes them, so train another version with it.'
                : 'Switch on “Remove repeated records” in the recipe, or tidy the source.'
            }`,
          }),
    });
  return out;
}

const unread = (table: HealthTable, column: string, count: number) => {
  const holds = HOLDS[table.columns.find((c) => c.name === column)?.type ?? 'text'] ?? 'something else';
  return {
    kind: 'unread' as const,
    title: `“${column}” cannot be read on ${some(count, 'row')} of ${table.label}`,
    text: `This column holds ${holds}, and anything else counts as blank. Correct it where the data is kept.`,
  };
};

/** Kinds of data that often help, by the words that tables and columns about them have. */
const IDEAS = {
  invoices: /invoice|payment|paid|overdue/i,
  tickets: /ticket|support|case|incident/i,
  usage: /login|usage|session|activity|seats used/i,
  satisfaction: /satisf|nps|csat|survey|rating/i,
  contact: /call|email|meeting|visit/i,
};
export type Idea = keyof typeof IDEAS;
/** What nothing among the data in use looks like. Nobody knows yet how much it would add. */
export function ideasFor(tables: Pick<HealthTable, 'label' | 'columns'>[]): Idea[] {
  const words = tables.map((t) => [t.label, ...t.columns.map((c) => c.name)].join(' ')).join(' ');
  return (Object.keys(IDEAS) as Idea[]).filter((idea) => !IDEAS[idea].test(words));
}
