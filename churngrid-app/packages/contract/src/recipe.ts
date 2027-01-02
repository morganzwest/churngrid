import { z } from 'zod';
import { Day, FilePass, Value } from './engine.ts';
import { idOf } from './ids.ts';
import { ColumnType } from './reading.ts';

/**
 * What columns mean and how they become facts (section 7 of the plan). The app keeps these as versions, and an engine
 * is given them together with the copies. Nothing here holds a row or the name of a person.
 */
const TableId = idOf('table');
const Column = z.string().min(1).max(80);
export const StepId = z.string().min(1).max(40);

/** What is done with a column of the main table (FR-51). `role`: it is the outcome, a date or a length named below. */
export const ColumnUse = z.enum(['use', 'show', 'after', 'overwritten', 'role']).meta({ id: 'ColumnUse' });
export type ColumnUse = z.infer<typeof ColumnUse>;

/** The day it happened, blank if it has not, or yes and no with the day that was recorded if there is one (FR-50). */
export const Outcome = z
  .strictObject({ kind: z.enum(['date', 'yes_no']), column: Column, at: Column.nullable() })
  .meta({ id: 'Outcome' });
export type Outcome = z.infer<typeof Outcome>;

/** How the rows of another table find their record (FR-52, FR-113, FR-115). */
export const Join = z
  .strictObject({
    table: TableId,
    by: z.enum(['id', 'name']),
    // A column of that table, and the one of the main table that holds the same
    column: Column,
    main: Column,
    // When each of its rows happened. Without one, today's value stands in for the past
    date: Column.nullable(),
    // Whether no record has more than one row. A table with neither this nor a date is shown and never used
    single: z.boolean(),
    on: z.boolean(),
  })
  .meta({ id: 'Join' });
export type Join = z.infer<typeof Join>;

export const DataMap = z
  .strictObject({
    main: TableId,
    id: Column,
    name: Column.nullable(),
    owner: Column.nullable(),
    start: Column.nullable(),
    // In months
    term: Column.nullable(),
    // What the record pays each month
    money: Column.nullable(),
    outcome: Outcome,
    // Every column of the main table, once
    columns: z
      .array(z.strictObject({ name: Column, use: ColumnUse }))
      .min(1)
      .max(200),
    joins: z.array(Join).max(50),
  })
  .meta({ id: 'DataMap' });
export type DataMap = z.infer<typeof DataMap>;

const step = <K extends string, S extends z.ZodRawShape>(kind: K, more: S) =>
  z
    .strictObject({ id: StepId, on: z.boolean(), kind: z.literal(kind), ...more })
    .meta({ id: `Step_${kind}`.replace(/_(.)/g, (_, letter: string) => letter.toUpperCase()) });
const days = z.int().min(1).max(730);

/** The steps, in order (section 7.2). What a step is called on the screen is worked out from this and never kept. */
export const Step = z
  .discriminatedUnion('kind', [
    // Clean
    step('dedupe', {}),
    step('tidy_ids', {}),
    step('dates', {}),
    step('spellings', {
      column: Column,
      fix: z
        .array(
          z.strictObject({
            was: z.string().max(200),
            // Itself, when a person keeps it apart
            becomes: z.string().max(200),
            // What was suggested, if anything was. Where it is not what it becomes, a person has decided (FR-55)
            suggested: z.string().max(200).nullable().optional(),
          }),
        )
        .max(1000),
    }),
    step('blanks', {}),
    // Join
    step('join', { table: TableId }),
    // Work out
    step('tenure', {}),
    step('renewal', {}),
    step('ratio', { over: Column, under: Column }),
    step('late', {
      table: TableId,
      due: Column,
      paid: Column,
      days,
      // The column that says whether a row is paid. One that is, and has no day, is left out. Recipes from before it have
      // none, and without one a row without a day is not paid
      status: Column.nullable().optional(),
    }),
    step('count', { table: TableId, days }),
    step('trend', { table: TableId, days }),
    step('since', { table: TableId }),
    step('mean', { table: TableId, column: Column, days }),
    step('lookup', { table: TableId, column: Column }),
    // Outside data
    step('companies', { column: Column }),
    // Jev
    step('jev', {
      table: TableId,
      column: Column,
      name: z.string().min(1).max(60),
      ask: z.enum(['yes_no', 'choice', 'score']),
      question: z.string().min(1).max(500),
      choices: z.array(z.string().min(1).max(60)).max(10),
      model: z.string().min(1).max(60),
      days,
    }),
  ])
  .meta({ id: 'Step' });
export type Step = z.infer<typeof Step>;

export const Recipe = z.strictObject({ steps: z.array(Step).max(300) }).meta({ id: 'Recipe' });
export type Recipe = z.infer<typeof Recipe>;

/** One thing the model may look at. Its key says where it comes from and stays the same from version to version. */
export const Fact = z
  .strictObject({
    key: z.string().min(1).max(200),
    label: z.string().min(1).max(200),
    kind: z.enum(['number', 'yes_no', 'category']),
    unit: z.enum(['none', 'count', 'days', 'months', 'years', 'hours', 'money', 'share']),
    // The table and column it comes from, when it is one column as it stands
    table: TableId.nullable(),
    column: Column.nullable(),
    // The step that works it out, for all others
    step: StepId.nullable(),
    // Before this day the past of the fact is not known (FR-61). What one record is like now then stands in for it, and
    // facts that count the rows of a table are unknown. Null when it is known all along
    known_from: Day.nullable(),
  })
  .meta({ id: 'Fact' });
export type Fact = z.infer<typeof Fact>;

/** What other systems sent about the records of a table, and no copy has replaced yet. */
export const Later = z
  .strictObject({
    // The column with the ID of the record
    key: Column,
    // Only what was sent. The rest is as it was
    rows: z
      .array(z.strictObject({ record: z.string().min(1).max(200), values: z.record(z.string(), Value) }))
      .max(5000),
  })
  .meta({ id: 'Later' });
export type Later = z.infer<typeof Later>;
/** One table as it is on some days. A part may be in several copies, and then its pass is given each time. */
export const TableCopies = z
  .strictObject({
    table: TableId,
    // For labels, such as `Tickets in last 90 days`
    name: z.string().min(1).max(200),
    columns: z
      .array(z.strictObject({ name: Column, type: ColumnType }))
      .min(1)
      .max(200),
    // Oldest first. The last is the one in use. Only the main table and tables without dates need older ones
    copies: z
      .array(z.strictObject({ taken: Day, parts: z.array(FilePass).min(1).max(256) }))
      .min(1)
      .max(36),
    // What other systems sent, which stands over the newest copy. A record that is not there is a new one
    later: Later.optional(),
  })
  .meta({ id: 'TableCopies' });
export type TableCopies = z.infer<typeof TableCopies>;

/** Which exact spellings a person has linked, and to what. No record: decided that it is none of them (FR-116). */
export const NameLinks = z
  .strictObject({
    table: TableId,
    links: z.array(z.strictObject({ name: z.string().max(300), record: z.string().max(200).nullable() })).max(200_000),
  })
  .meta({ id: 'NameLinks' });
export type NameLinks = z.infer<typeof NameLinks>;

/**
 * What the register says about one company, as days (FR-57), so that it can be judged as of any of them. Nothing in it
 * is from the customer's own tables but the number.
 */
export const CompanyAnswer = z
  .strictObject({
    // As the table writes it, without the spaces around it
    number: z.string().min(1).max(40),
    created: Day.nullable(),
    closed: Day.nullable(),
    // The days on which it can be told whether accounts were overdue, both included. No first day: it never can
    from: Day.nullable(),
    until: Day.nullable(),
    // When they were, both days included. No last day: they still are
    late: z.array(z.strictObject({ from: Day, until: Day.nullable() })).max(50),
  })
  .meta({ id: 'CompanyAnswer' });
export type CompanyAnswer = z.infer<typeof CompanyAnswer>;

/**
 * What Jev said about the notes that one step asks about (FR-58). Each note is a hash of its text, so that no text has to
 * be kept beside its answer, and the engine works out the same from the same text.
 */
export const JevAnswers = z
  .strictObject({
    step: StepId,
    // 1 or 0 for yes or no, or the place of the answer among the choices
    answers: z.record(z.string().regex(/^[0-9a-f]{16}$/), z.int().min(0).max(9)),
  })
  .meta({ id: 'JevAnswers' });
export type JevAnswers = z.infer<typeof JevAnswers>;

/** Everything that `prepare` needs. The same for training, for everyone and for a preview (FR-60). */
export const Prepared = z
  .strictObject({
    // The day it is, for the organisation
    today: Day,
    // How many days ahead the question looks
    horizon: z.union([z.literal(30), z.literal(60), z.literal(90), z.literal(180)]),
    map: DataMap,
    recipe: Recipe,
    tables: z.array(TableCopies).min(1).max(51),
    names: z.array(NameLinks).max(50),
    // For a step that asks Companies House. A number without an answer is unknown
    companies: z.array(CompanyAnswer).max(100_000).optional(),
    // For steps that ask Jev. A note without an answer is left out
    jev: z.array(JevAnswers).max(300).optional(),
  })
  .meta({ id: 'Prepared' });
export type Prepared = z.infer<typeof Prepared>;

/** One record that is sent and not stored, or read out of the copies by the app, with its rows of other tables. */
export const OneRecord = z
  .strictObject({
    record_id: z.string().min(1).max(200),
    record: z.record(z.string(), Value),
    related: z
      .array(
        z.strictObject({
          table: TableId,
          rows: z.array(z.record(z.string(), Value)).max(10_000),
          // For rows that were read out of a copy: the first day that the table can speak for today, and the day it is
          // read as of, both as the engine gives them. Without them the model's facts say since when a table is known,
          // and the rows are as of the day asked about
          first: Day.optional(),
          until: Day.optional(),
        }),
      )
      .max(50),
    // Tables whose rows cannot be told for this record, such as when another record has the same ID (FR-118). Facts about them
    // are unknown. A table that is in neither list has no rows
    unmatched: z.array(TableId).max(50).optional(),
    // For a step that asks Companies House
    companies: z.array(CompanyAnswer).max(1).optional(),
    // For steps that ask Jev, about its rows of other tables
    jev: z.array(JevAnswers).max(300).optional(),
    // It was read out of the copies. What is odd about it, such as a fee below zero, is then no reason to refuse it
    stored: z.boolean().optional(),
  })
  .meta({ id: 'OneRecord' });
export type OneRecord = z.infer<typeof OneRecord>;
