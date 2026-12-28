import { setImmediate } from 'node:timers/promises';
import { type ColumnType, type DataMap, Fault } from '@churngrid/contract';
import type { Tx } from '@churngrid/db';
import {
  type Asks,
  JEV_MODEL,
  type Names,
  namesOf,
  noteKey,
  POUNDS_PER_TOKEN,
  type Question,
  room,
  roughly,
  type Trial,
  tryQuestion,
} from '@churngrid/enrich';
import { newest, tableNames } from '@churngrid/maps';
import { CannotDo } from '@churngrid/queue';
import { Copies, placeOf, readManifest, type Workspace } from '@churngrid/sources';
import { z } from 'zod';
import { inUse } from './in-use.ts';
import { asksJev, datedIn, everIn, type Jev, type WithOutside } from './prepared.ts';

type Reads = Pick<WithOutside, 'db' | 'store'>;
/** What somebody wants to know about each note. */
export const NewQuestion = z.strictObject({
  table: z.string().max(40),
  column: z.string().max(200),
  name: z.string().trim().max(60),
  ask: z.enum(['yes_no', 'choice', 'score']),
  question: z.string().trim().max(500),
  // How many and how long they may be is said in words below
  choices: z.array(z.string().trim().min(1).max(700)).max(700),
});
export type NewQuestion = z.infer<typeof NewQuestion>;
/** Over how many days before each reference date the answers are summed up. */
const DAYS = 90;
export const asStep = (q: NewQuestion, id: string): Jev => ({
  id,
  on: true,
  kind: 'jev',
  ...q,
  model: JEV_MODEL,
  days: DAYS,
});

/** Why a question is not one for Jev (FR-59): it says what a note says, and the model works out who may leave. */
export function notForJev({
  name,
  ask,
  question,
  choices,
}: NewQuestion): { field: keyof NewQuestion; message: string } | undefined {
  const about = question.toLowerCase();
  const wrong = (field: keyof NewQuestion, message: string) => ({ field, message });
  if (!name) return wrong('name', 'Give it a short name, for the list of facts.');
  if (!question) return wrong('question', 'Say what you want to know.');
  if (
    /\b(churn|leav(e|ing)|cancel(ling|s)?|renew(ing|s)?|stay(ing)?)\b/.test(about) &&
    AHEAD.test(about) &&
    !SAID.test(about)
  )
    return wrong('question', 'Ask what the note says. ChurnGrid works out what may happen.');
  if (/\bhow (many|much|often|long)\b|\bwhat (date|day|time)\b|^when\b/.test(about))
    return wrong('question', 'Jev is weak at sums, dates and counting. Use a step that works them out.');
  if (new Set(choices.map((c) => c.toLowerCase())).size < choices.length)
    return wrong('choices', 'Two of the answers are the same.');
  if (choices.some((c) => c.length > 60)) return wrong('choices', 'Use at most 60 characters for each.');
  if (ask === 'yes_no' && choices.length > 0) return wrong('choices', 'Yes or no needs no other answers.');
  if (ask === 'choice' && (choices.length < 2 || choices.length > 10))
    return wrong('choices', 'Give two to ten answers, one per line.');
  if (ask === 'score' && (choices.length !== 5 || choices.some((c) => !/\p{L}/u.test(c))))
    return wrong('choices', 'Say in words what each of the five scores means, one per line.');
  return undefined;
}
const AHEAD =
  /\b(will|going to|about to|plan(s|ning)? to|likely|might|may|risk|chances?|probab(le|ly|ility)|predict)\b/;
const SAID = /\b(says?|said|mentions?|mentioned|writes?|written|threatens?|asks?)\b/;

/** Columns with text to read, in tables whose rows have a date. */
export async function textColumns(tx: Tx, map: DataMap): Promise<{ table: string; column: string; name: string }[]> {
  const names = await tableNames(tx);
  const tables = await newest(tx);
  return datedIn(map).flatMap(({ table, column: key }) => {
    const its = tables.find((t) => t.table.id === table)?.columns ?? [];
    return its
      .filter((c) => c.name !== key && (TEXT.includes(c.type) || (SHORT.includes(c.type) && NOTES.test(c.name))))
      .map((c) => ({ table, column: c.name, name: `${c.name} in ${(names.get(table) ?? '').toLowerCase()}` }));
  });
}
const TEXT: ColumnType[] = ['long_text', 'text'];
/** Notes can be so short, or so few, that they look like something else. */
const SHORT: ColumnType[] = ['category', 'id'];
const NAMES: ColumnType[] = ['text', ...SHORT];
const NOTES = /note|comment|message|subject|description|feedback|summary/i;

/** Every value of some columns of the newest copy, without a copy of the table in memory. */
async function* values(o: Reads, tenant: Workspace, table: string, columns: string[]): AsyncIterable<string> {
  const now = (await o.db.withTenant(tenant, newest)).find((t) => t.table.id === table);
  const there = columns.filter((name) => now?.columns.some((c) => c.name === name));
  if (!now || there.length === 0) return;
  const place = placeOf(await readManifest(o.store, tenant, table, now.kept.at));
  let rows = 0;
  for await (const row of new Copies(o.store, 0).each(tenant, place, there)) {
    for (const name of there) if (row[name] !== null && row[name] !== undefined) yield String(row[name]);
    // Whoever reads this hashes and compares every value, and others want their turn too
    if (++rows % 500 === 0) await setImmediate();
  }
}

const PEOPLE =
  /contact|person|owner|manager|agent|author|surname|(first|last|full|user|staff|employee).?name|signed|(added|created|written|assigned).?(by|to)/i;
const COMPANIES = /name|company|client|customer|account/i;
type Asked = { table: string; column: string }[];
/** Which columns of a table hold names, and whether those are of people. */
export function namedIn(
  table: string,
  columns: { name: string; type: ColumnType }[],
  maps: DataMap[],
  asked: Asked,
): { name: string; person: boolean }[] {
  const roles = maps.filter((m) => m.main === table);
  return columns.flatMap(({ name, type }) => {
    // Without a column of IDs the names are the IDs
    if (roles.some((m) => (m.name ?? m.id) === name)) return [{ name, person: false }];
    if (roles.some((m) => m.owner === name)) return [{ name, person: true }];
    // An ID is no name, and there are as many of them as there are clients
    if (roles.some((m) => m.id === name) || !NAMES.includes(type)) return [];
    // “Client notes” are about a client. If each of them were a name, nothing would be left of them
    if (NOTES.test(name) || asked.some((a) => a.table === table && a.column === name)) return [];
    const person = PEOPLE.test(name);
    return person || COMPANIES.test(name) ? [{ name, person }] : [];
  });
}
/**
 * The names in the tables that a map uses, so that they can be masked. Those of the main table come from its older copies
 * too: whoever has left may be gone from the newest, and their notes are still there.
 */
async function namesIn(o: Reads, tenant: Workspace, maps: DataMap[], asked: Asked): Promise<Names> {
  const tables = await o.db.withTenant(tenant, newest);
  const [companies, people] = [new Set<string>(), new Set<string>()];
  const used = new Set(maps.flatMap((m) => [m.main, ...m.joins.filter((j) => j.on).map((j) => j.table)]));
  for (const table of used) {
    const map = maps.find((m) => m.main === table);
    const columns = tables.find((t) => t.table.id === table)?.columns ?? [];
    for (const { name, person } of namedIn(table, columns, maps, asked)) {
      const into = person ? people : companies;
      const found = map ? ever(o, tenant, map, name) : values(o, tenant, table, [name]);
      const most = into.size + MOST_NAMES;
      for await (const value of found) {
        if (into.size === most) break;
        // Anything longer is a text and no name
        if (value.length <= 100 && /\p{L}{2}/u.test(value)) into.add(value);
      }
    }
  }
  return namesOf(companies, people);
}
/** In one column. */
const MOST_NAMES = 100_000;
async function* ever(o: Reads, tenant: Workspace, map: DataMap, column: string): AsyncIterable<string> {
  try {
    yield* everIn(o, tenant, map, column);
  } catch (error) {
    // The map does not fit its tables any more, but there are still names in them
    if (!(error instanceof CannotDo)) throw error;
    yield* values(o, tenant, map.main, [column]);
  }
}

/** What all recipes of a workspace ask. */
export async function allAsks(o: Reads, tenant: Workspace): Promise<Asks> {
  const asking = (await o.db.withTenant(tenant, inUse)).filter((u) => asksJev(u.recipe, u.map).length > 0);
  const maps = asking.map((u) => u.map);
  const steps = asking.flatMap((u) => asksJev(u.recipe, u.map));
  // The same question can be in a draft and in what is saved
  const each = new Map(
    steps.map((s) => [JSON.stringify([s.table, s.column, s.ask, s.question, s.choices, s.model]), s]),
  );
  return {
    names: () => namesIn(o, tenant, maps, steps),
    of: [...each.values()].map((s) => ({ question: s, notes: () => values(o, tenant, s.table, [s.column]) })),
  };
}

export interface Tried extends Trial {
  /** How many different notes would be sent, and what they would cost. */
  notes: number;
  pounds: number;
}
const FEW = 5;
/** A question is tried on a few real notes before it is added (FR-58). The same ones each time, which costs nothing. */
export async function tryOut(
  o: WithOutside,
  tenant: Workspace,
  form: { map: DataMap; question: NewQuestion; others: number },
): Promise<Tried> {
  const { map, question: q, others } = form;
  const question: Question = asStep(q, '');
  const seen = new Set<string>();
  let few: { key: string; note: string }[] = [];
  let tokens = 0;
  for await (const note of values(o, tenant, q.table, [q.column])) {
    const key = noteKey(note);
    if (!note.trim() || seen.has(key)) continue;
    if (seen.size === room(others + 1)) break;
    seen.add(key);
    tokens += roughly({ question, text: note });
    if (few.length < FEW || key < (few.at(-1)?.key ?? ''))
      few = [...few, { key, note }].sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, FEW);
  }
  if (few.length === 0) throw new Fault('not-allowed', 'This column has no text in it.');
  const names = await namesIn(o, tenant, [map], [q]);
  const trial = await tryQuestion(o, tenant, { question, notes: few.map((f) => f.note), names });
  return { ...trial, notes: seen.size, pounds: tokens * POUNDS_PER_TOKEN };
}
