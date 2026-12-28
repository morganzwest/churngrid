import {
  type ColumnType,
  type ColumnUse,
  type DataMap,
  type IdMatch,
  type Join,
  MOST_NAMES,
  type NameMatch,
  type Question,
} from '@churngrid/contract';

/** What is known about a table without looking at its rows. */
export interface Column {
  name: string;
  type: ColumnType;
  blank: number;
  distinct: number;
  /** There are more different values than were counted. */
  more: boolean;
  /** Of dates, the latest. */
  last?: string | null | undefined;
}
export interface Table {
  id: string;
  label: string;
  rows: number;
  columns: Column[];
}
/** The part of a map that is about the main table alone. */
export type MainMap = Omit<DataMap, 'joins'>;

/** `Client ID`, `clientId` and `client_id` are the same words. */
const plain = (name: string) =>
  name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
const find = (columns: Column[], words: RegExp, types?: ColumnType[]) =>
  columns.find((c) => words.test(plain(c.name)) && (!types || types.includes(c.type)))?.name ?? null;
const unique = (c: Column, rows: number) => c.blank === 0 && (c.distinct >= rows || (c.more && c.type === 'id'));
/** Different in every row, as an ID is. An amount can be too, by chance or because it is in pence. */
const tellsApart = (c: Column, rows: number) => unique(c, rows) && (c.type !== 'number' || ID_LIKE.test(plain(c.name)));

const ENDED = /left|churn|cancel|closed|lost|ended|leav|end_date/;
const ID_LIKE = /(^|_)(id|ref|code|no|number|key|crn)$/;
/** They hold nothing that could say which record a row is about. */
const NOT_IDS: ColumnType[] = ['date', 'yes_no', 'empty', 'long_text'];
/** A date of somebody else, or of the row itself. */
const ANOTHER = /manager|owner|contact|updated|modified/;

/** The table with one row for each record. Of two that look as likely, the one that is used now. */
export function suggestMain(tables: Table[], now?: string): Table | undefined {
  const score = (t: Table) => {
    const [first] = t.columns;
    return (
      (find(t.columns, /left|churn|cancel|closed|lost|ended|leav|late$/) ? 4 : 0) +
      (first && unique(first, t.rows) ? 2 : 0) +
      (find(t.columns, /name/) ? 1 : 0) +
      (find(t.columns, /renew|contract/) ? 2 : 0) +
      (/client|customer|compan|account|member|subscri/i.test(t.label) ? 2 : 0)
    );
  };
  return [...tables].sort(
    (a, b) => score(b) - score(a) || Number(b.id === now) - Number(a.id === now) || a.rows - b.rows,
  )[0];
}

/** Everything about the main table, from the names of its columns and what they hold (FR-49). */
export function suggestMap(main: Table, question?: Question): MainMap {
  const all = main.columns;
  const id =
    all.find((c) => unique(c, main.rows) && /id|ref|code|no$|number$/.test(plain(c.name))) ??
    all.find((c) => /(^|_)id$/.test(plain(c.name))) ??
    all.find((c) => unique(c, main.rows)) ??
    [...all].sort((a, b) => b.distinct - a.distinct)[0];
  if (!id) throw new Error('A table without columns');
  const others = all.filter((c) => c !== id);
  const map: MainMap = {
    main: main.id,
    id: id.name,
    name:
      find(others, /name/, ['text', 'category', 'id']) ??
      find(others, /^(company|client|customer|account|member)$/, ['text', 'category']),
    owner: find(all, /manager|owner|(^|_)rep$/),
    start: find(
      all.filter((c) => !ANOTHER.test(plain(c.name))),
      /start|since|joined|became|created|signed/,
      ['date'],
    ),
    term: find(all, /term|contract_months|contract_length|length/, ['number']),
    // An amount for a year, or for ever, would make the value at risk many times too high
    money:
      find(all, /monthly|month$|mrr/, ['number']) ??
      find(
        all.filter((c) => !/annual|year|arr$|lifetime|to_date/.test(plain(c.name))),
        /fee|revenue|total|amount|price|spend|value/,
        ['number'],
      ),
    outcome: suggestOutcome(all, question),
    columns: [],
  };
  return withUses(map, main);
}
/** The word of a question that says what happened: “late” of pay late and paid late, “cancel” of cancel and cancelled. */
const wordOf = (question?: Question) => {
  const past = plain(question?.past ?? '').split('_');
  const word = plain(question?.will ?? '')
    .split('_')
    .find((w) => w.length > 3 && past.some((p) => p.startsWith(w)));
  // As a word of its own, so that neither a template nor the latest invoice is late
  return word ? new RegExp(`(^|_)${word}(d|s|${word.at(-1)}?ed)?(_|$)`) : null;
};
function suggestOutcome(all: Column[], question?: Question): MainMap['outcome'] {
  const own = wordOf(question);
  const kind = (['date', 'yes_no'] as const).find((k) => own && find(all, own, [k]));
  const asked = kind && outcomeOf(all, kind, question);
  if (asked) return asked;
  const date = find(all, ENDED, ['date']);
  if (date) return { kind: 'date', column: date, at: null };
  const answer = outcomeOf(all, 'yes_no');
  // Something has to be chosen. If nothing holds dates, the page says so
  return answer ?? { kind: 'date', column: find(all, /./, ['date']) ?? all[0]?.name ?? '', at: null };
}
/** The likeliest outcome of one kind, or null when no column holds that. */
export function outcomeOf(all: Column[], kind: 'date' | 'yes_no', question?: Question): MainMap['outcome'] | null {
  const own = wordOf(question);
  const words = kind === 'date' ? ENDED : /left|churn|cancel|lost|leav|late|outcome|target/;
  const column = (own && find(all, own, [kind])) ?? find(all, words, [kind]) ?? find(all, /./, [kind]);
  // The day a yes or no was written down
  const at = kind === 'date' ? null : find(all, /review|recorded|as_of|snapshot|period|quarter|proposal/, ['date']);
  return column ? { kind, column, at } : null;
}

/** What to do with a column (FR-51). What is filled in once a client has left would give the answer away. */
export function suggestUse(c: Column, map: MainMap, rows: number): ColumnUse {
  const { name, type } = c;
  if ([map.id, map.name, map.owner].includes(name)) return 'show';
  if ([map.outcome.column, map.outcome.at, map.start, map.term].includes(name)) return 'role';
  const words = plain(name);
  if (/reason|leaving|exit|cancel|churn|closed/.test(words)) return 'after';
  if (type === 'date') return /renew|next|expir|(^|_)ends?(_|$)/.test(words) ? 'overwritten' : 'show';
  if (/^status$|stage/.test(words) && type !== 'number') return 'after';
  return ['long_text', 'text', 'id', 'empty'].includes(type) || tellsApart(c, rows) ? 'show' : 'use';
}
/** Keeps what somebody chose. A column that got or lost a part of its own is worked out again, and IDs and names never count. */
export function withUses(map: MainMap, main: Table): MainMap {
  const before = new Map(map.columns.map((c) => [c.name, c.use]));
  return {
    ...map,
    columns: main.columns.map((c) => {
      const use = suggestUse(c, map, main.rows);
      const known = before.get(c.name);
      const fixed = use === 'role' || c.name === map.id || c.name === map.name;
      return { name: c.name, use: fixed || known === undefined || known === 'role' ? use : known };
    }),
  };
}

/** Columns of the main table that could say which record is meant in another system (FR-52). The ID comes first. */
export const keysOf = (main: Table, map: MainMap): string[] => [
  map.id,
  ...main.columns
    .filter(
      (c) =>
        ![map.id, map.name, map.owner].includes(c.name) &&
        !NOT_IDS.includes(c.type) &&
        ID_LIKE.test(plain(c.name)) &&
        (c.more || c.distinct > 0.8 * (main.rows - c.blank)),
    )
    .map((c) => c.name),
];
/** Columns of another table that could hold one of those, and ones that could hold a name. */
export const idColumns = (t: Table): string[] =>
  t.columns
    .filter((c) => !NOT_IDS.includes(c.type) && (c.type !== 'number' || ID_LIKE.test(plain(c.name))))
    .map((c) => c.name);
export const nameColumns = (t: Table): string[] =>
  t.columns.filter((c) => ['text', 'category', 'id'].includes(c.type)).map((c) => c.name);

/** Where somebody asks for another kind of match, before anything is counted. */
export const likelyId = (t: Table, key: string): string | null =>
  t.columns.find((c) => plain(c.name) === plain(key))?.name ??
  find(t.columns, ID_LIKE, ['id', 'number', 'category', 'text']) ??
  idColumns(t)[0] ??
  null;
export const likelyName = (t: Table): string | null =>
  find(t.columns, /name|company|client$|customer|account$|member/, ['text', 'category']) ?? nameColumns(t)[0] ?? null;
/** When the rows of a table happened. */
export const dateOf = (t: Table): string | null =>
  find(t.columns, /opened|issued|created|sent|date|(^|_)(on|at)$/, ['date']) ?? find(t.columns, /./, ['date']);

/** An ID beats a name. By itself a join is only added when it is a good one, and a person may ask for a poor one. */
export function suggestJoin(
  t: Table,
  { id, name }: { id: IdMatch | null; name: NameMatch | null },
  asked: boolean,
): Join | null {
  const good = (m: IdMatch | NameMatch | null, alone: number, wanted: number) =>
    m !== null && m.rows > 0 && m.found / m.rows > (asked ? wanted : alone);
  const byName = name !== null && name.names <= MOST_NAMES && good(name, 0.3, 0.2);
  const by = good(id, 0.6, 0.05) ? ('id' as const) : byName ? ('name' as const) : null;
  const found = by === 'id' ? id : name;
  if (!by || !found) return null;
  return { table: t.id, by, column: found.column, main: found.main, date: dateOf(t), single: found.single, on: true };
}
