import { z } from 'zod';
import type { Value } from './engine.ts';

/** Values by the names of their columns. */
export type Row = Record<string, Value>;
/** By the name of their table. Null when nobody can tell which rows belong to the record (FR-118). */
export type Related = Record<string, Row[] | null>;
const [MOST_COLUMNS, MOST_TABLES, MOST_ROWS] = [200, 50, 10_000];
const LONG = 200;

type Wrong = { path: string[]; message: string } | undefined;
/** Half of a character, or the one of no length. JSON can say both, and neither the engine nor a database takes them. */
export const unkept = (text: string) => /[\0\p{Surrogate}]/u.test(text);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function inRow(row: unknown): Wrong {
  if (!isObject(row)) return { path: [], message: 'Send an object with a value for each column.' };
  const all = Object.entries(row);
  if (all.length > MOST_COLUMNS) return { path: [], message: `At most ${MOST_COLUMNS} columns can be sent.` };
  for (const [name, value] of all) {
    if (name.length > LONG) return { path: [], message: 'The name of a column is too long.' };
    if (unkept(name)) return { path: [], message: 'The name of a column holds a character that cannot be kept.' };
    if (typeof value === 'string' && unkept(value))
      return { path: [name], message: 'This holds a character that cannot be kept.' };
    if (value !== null && !['string', 'number', 'boolean'].includes(typeof value))
      return { path: [name], message: 'Send text, a number, true, false or null.' };
    // JSON can say one that no computer can count with
    if (typeof value === 'number' && !Number.isFinite(value))
      return { path: [name], message: 'This number is too large.' };
  }
  return undefined;
}
function inRelated(related: unknown): Wrong {
  if (!isObject(related)) return { path: [], message: 'Send an object with a list of rows for each table.' };
  const all = Object.entries(related);
  if (all.length > MOST_TABLES) return { path: [], message: `At most ${MOST_TABLES} tables can be sent.` };
  let count = 0;
  for (const [table, rows] of all) {
    if (table.length > LONG) return { path: [], message: 'The name of a table is too long.' };
    if (unkept(table)) return { path: [], message: 'The name of a table holds a character that cannot be kept.' };
    if (rows === null) continue;
    if (!Array.isArray(rows)) return { path: [table], message: 'Send a list of rows, or null.' };
    count += rows.length;
    if (count > MOST_ROWS)
      return { path: [], message: `One record can bring at most ${MOST_ROWS.toLocaleString('en-GB')} rows.` };
    for (const [n, row] of rows.entries()) {
      const wrong = inRow(row);
      if (wrong) return { path: [table, String(n), ...wrong.path], message: wrong.message };
    }
  }
  return undefined;
}
/** Stops at the first thing that is wrong. A list of all of them could be a hundred times as large as what was sent. */
const first = <T>(look: (given: unknown) => Wrong, shape: object) =>
  z
    .unknown()
    .superRefine((given, ctx) => {
      const wrong = look(given);
      if (wrong) ctx.addIssue({ code: 'custom', ...wrong });
    })
    .meta({ type: 'object', ...shape }) as unknown as z.ZodType<T, T>;

const values = { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } };
/** A record that is sent, or one row about it. */
export const Row = first<Row>(inRow, { ...values, maxProperties: MOST_COLUMNS });
export const Related = first<Related>(inRelated, {
  additionalProperties: { type: ['array', 'null'], items: values, maxItems: MOST_ROWS },
  maxProperties: MOST_TABLES,
});
/** One line of many records that are sent together (13.1 in the plan). */
export const SentRecord = z.strictObject(
  {
    record: Row.describe('By the names of its columns, with its ID'),
    related: Related.optional().describe(
      'Rows about it, by the name of their table. Leave a table out, or send null, as when one record is scored',
    ),
  },
  {
    error: ({ code }) =>
      code === 'unrecognized_keys' ? 'Send only record and related.' : 'Send an object with a record.',
  },
);
export type SentRecord = z.infer<typeof SentRecord>;
