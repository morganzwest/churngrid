import { z } from 'zod';
import { Day, FilePass, Fingerprint, Value } from './engine.ts';
import { idOf } from './ids.ts';
import { ColumnType } from './reading.ts';
import { Fact, Prepared, Step, StepId } from './recipe.ts';

/** What is asked of the engine with a job of kind `prepare` (sections 7 and 8.1 of the plan). `do` says which. */
const count = z.int().min(0);
const RecordId = z.string().min(1).max(200);
const Text = z.string().max(200);

/** `suggest` starts from the map and ignores the recipe. `describe` is about the steps of the recipe as they are. */
export const SuggestRequest = z
  .strictObject({ do: z.enum(['suggest', 'describe']), data: Prepared })
  .meta({ id: 'SuggestRequest' });
export type SuggestRequest = z.infer<typeof SuggestRequest>;

export const DescribedStep = z
  .strictObject({
    step: Step,
    title: z.string().min(1).max(300),
    // Why it is there and what it finds in these copies. Holds counts and names of columns, and nothing out of a row
    why: z.string().max(1000),
    // Rows or values it changes. Null for a step that works something out
    count: count.nullable(),
  })
  .meta({ id: 'DescribedStep' });
export type DescribedStep = z.infer<typeof DescribedStep>;
export const Described = z.strictObject({ steps: z.array(DescribedStep).max(300) }).meta({ id: 'Described' });
export type Described = z.infer<typeof Described>;

/** One record as of a day, with a value for each fact, in the order of the facts. */
export const PreparedRow = z
  .strictObject({ record_id: RecordId, name: z.string().max(300).nullable(), values: z.array(Value).max(700) })
  .meta({ id: 'PreparedRow' });
export type PreparedRow = z.infer<typeof PreparedRow>;

/** What one step does to real rows (FR-55). It is worked out as if the step were on. */
export const ShowRequest = z
  .strictObject({ do: z.literal('show'), data: Prepared, step: StepId })
  .meta({ id: 'ShowRequest' });
export type ShowRequest = z.infer<typeof ShowRequest>;

export const Change = z.strictObject({ was: Text, becomes: Text, rows: z.int().min(1) }).meta({ id: 'Change' });
export type Change = z.infer<typeof Change>;
export const Shown = z
  .strictObject({
    step: DescribedStep,
    // Spellings and IDs that become another, the most frequent first
    changes: z.array(Change).max(1000).optional(),
    // Spellings that look alike. Nothing happens to them until a person adds them to the step
    offered: z.array(Change).max(100).optional(),
    // Records with more than one row, and how many they have
    repeats: z
      .array(z.strictObject({ record_id: RecordId, rows: z.int().min(2) }))
      .max(100)
      .optional(),
    // Columns that the step reads or marks, with how many of their rows are blank
    columns: z
      .array(
        z.strictObject({ table: idOf('table'), name: z.string().max(80), type: ColumnType, rows: count, blank: count }),
      )
      .max(1000)
      .optional(),
    join: z
      .strictObject({
        rows: count,
        // Rows that find their record, and how many of those only once the ID was tidied
        matched: count,
        tidied: count,
        // IDs of the main table that belong to several records, and that would be the same as another once tidied
        shared: count,
        clashing: count,
        // As it is written in that table, and the record it belongs to. The ones without a record first
        examples: z
          .array(z.strictObject({ value: Text, record_id: RecordId.nullable(), rows: z.int().min(1) }))
          .max(40),
      })
      .optional(),
    // What the step works out, for a few records as of today
    facts: z.array(Fact).max(10).optional(),
    rows: z.array(PreparedRow).max(10).optional(),
  })
  .meta({ id: 'Shown' });
export type Shown = z.infer<typeof Shown>;

/** Every fact, for the records asked for or for the first few. */
export const PreviewRequest = z
  .strictObject({ do: z.literal('preview'), data: Prepared, records: z.array(RecordId).max(50) })
  .meta({ id: 'PreviewRequest' });
export type PreviewRequest = z.infer<typeof PreviewRequest>;
export const FactsPreview = z
  .strictObject({
    // Records that are active today, which `known` is out of
    records: count,
    facts: z.array(z.strictObject({ fact: Fact, known: count })).max(700),
    rows: z.array(PreparedRow).max(50),
  })
  .meta({ id: 'FactsPreview' });
export type FactsPreview = z.infer<typeof FactsPreview>;

/** What "Leave it out" switches off: a column of the main table, a joined table or a step of the recipe. */
export const LeaveOut = z
  .strictObject({ kind: z.enum(['column', 'table', 'step']), id: z.string().min(1).max(80) })
  .meta({ id: 'LeaveOut' });
export type LeaveOut = z.infer<typeof LeaveOut>;

/** One line of "Is the data good enough?" (FR-64 to FR-68). The app says it in words. Shares are between 0 and 1. */
export const Check = z
  .discriminatedUnion('code', [
    z.strictObject({
      code: z.enum(['records', 'outcomes']),
      level: z.enum(['ok', 'warn', 'stop']),
      found: count,
      needed: count,
    }),
    z.strictObject({ code: z.literal('dated'), level: z.enum(['ok', 'warn']) }),
    // Of the rows to learn from, how many are "yes"
    z.strictObject({ code: z.literal('balance'), level: z.enum(['ok', 'warn']), share: z.number().min(0).max(1) }),
    // Records that did not end in "yes". Without enough of them there is nothing to compare with
    z.strictObject({ code: z.literal('others'), level: z.literal('stop'), found: count, needed: count }),
    // Records left out because their outcome has no day, records that older copies have and the newest one lacks, and
    // records of which nobody knows when they began, so that they are learned from for all of the time
    z.strictObject({ code: z.enum(['no_day', 'gone', 'no_start']), level: z.literal('warn'), found: count }),
    // For every record the outcome has happened already, so there would be none to score
    z.strictObject({ code: z.literal('nobody'), level: z.literal('warn') }),
    // The rows of a joined table stop some time before its newest copy was made. Later days are not learned from
    z.strictObject({
      code: z.literal('stopped'),
      level: z.literal('warn'),
      label: Text,
      last: Day,
      leave_out: LeaveOut,
    }),
    z.strictObject({ code: z.literal('no_leak'), level: z.literal('ok') }),
    // One fact by itself puts a "yes" above a "no" in this share of pairs. A leak is a warning when it comes close to the
    // limit, or when most of the values are from before the outcome already
    z.strictObject({
      code: z.literal('leak_alone'),
      level: z.enum(['warn', 'stop']),
      label: Text,
      ranked: z.number().min(0).max(1),
      leave_out: LeaveOut,
    }),
    // A column, a table or a detail that is there for one group far more than for the other. With `leak_value` it is one
    // of its values that hardly anybody has but those with a "yes"
    z.strictObject({
      code: z.enum(['leak_filled', 'leak_value', 'leak_covers']),
      level: z.enum(['warn', 'stop']),
      label: Text,
      yes: z.number().min(0).max(1),
      rest: z.number().min(0).max(1),
      leave_out: LeaveOut,
    }),
  ])
  .meta({ id: 'Check' });
export type Check = z.infer<typeof Check>;

export const CheckRequest = z.strictObject({ do: z.literal('check'), data: Prepared }).meta({ id: 'CheckRequest' });
export type CheckRequest = z.infer<typeof CheckRequest>;
export const Checked = z.strictObject({ checks: z.array(Check).min(1).max(700) }).meta({ id: 'Checked' });
export type Checked = z.infer<typeof Checked>;

/** The rows to learn from, frozen (FR-62, FR-63). Nothing is written when one of the checks stops training. */
export const DatasetRequest = z
  .strictObject({
    do: z.literal('dataset'),
    data: Prepared,
    into: FilePass,
    // Finished actions, which may have changed what happened next (FR-95)
    contacts: z.array(z.strictObject({ record_id: z.string().min(1).max(200), at: Day })).max(20_000),
  })
  .meta({ id: 'DatasetRequest' });
export type DatasetRequest = z.infer<typeof DatasetRequest>;
export const Dataset = z
  .strictObject({
    // Of what the rows hold. The same copies, map and recipe give the same one again
    fingerprint: Fingerprint,
    size: count,
    rows: count,
    records: count,
    outcomes: count,
    // The first and the last reference date
    from: Day,
    to: Day,
    // How the facts were worked out. A model is only ever asked with the version it learned from
    prepare: z.int().min(1),
    facts: z.array(Fact).max(700),
    // Rows with a contact between their reference date and the end of the window. Datasets from before this was counted
    // do not say
    contacted: count.optional(),
  })
  .meta({ id: 'Dataset' });
export type Dataset = z.infer<typeof Dataset>;
export const DatasetResult = z
  .strictObject({ checks: Checked.shape.checks, dataset: Dataset.optional() })
  .meta({ id: 'DatasetResult' });
export type DatasetResult = z.infer<typeof DatasetResult>;
