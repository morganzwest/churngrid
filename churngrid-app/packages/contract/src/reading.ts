import { z } from 'zod';
import { Day, FilePass, Fingerprint } from './engine.ts';

/** What a column holds (FR-41). */
export const ColumnType = z
  .enum(['number', 'date', 'yes_no', 'category', 'id', 'text', 'long_text', 'empty'])
  .meta({ id: 'ColumnType' });
export type ColumnType = z.infer<typeof ColumnType>;

/** Why a column is left out unless somebody asks for it (FR-43). */
export const ColumnFlag = z
  .enum(['email', 'phone', 'person', 'address', 'birth', 'card', 'national_insurance'])
  .meta({ id: 'ColumnFlag' });
export type ColumnFlag = z.infer<typeof ColumnFlag>;

export const Separator = z.enum([',', ';', '\t', '|']);
export const Encoding = z.enum(['utf-8', 'utf-16-le', 'utf-16-be', 'windows-1252']);

/** How values are written, where that is not certain. Shown with the preview, and a person can change it (FR-38, FR-42). */
export const Writing = z
  .strictObject({
    // 03/04/2025 is the 3rd of April when true
    day_first: z.boolean().optional(),
    // 1.234,56 when true
    comma_decimal: z.boolean().optional(),
    // Days counted from 1900, as a spreadsheet keeps them
    serial: z.boolean().optional(),
  })
  .meta({ id: 'Writing' });
export type Writing = z.infer<typeof Writing>;

const count = z.int().min(0);
export const ColumnName = z.string().min(1).max(80);

export const ColumnProfile = z
  .strictObject({
    name: ColumnName,
    type: ColumnType,
    writing: Writing,
    // Whether the order of day and month was only assumed, because no value settles it
    assumed: z.boolean(),
    blank: count,
    // Different values, up to a limit. `more` when there are more than that
    distinct: count,
    more: z.boolean(),
    // No blanks and no repeats in the rows looked at
    unique: z.boolean(),
    // Of the rows looked at, how many do not fit the type and become blank
    misfits: count,
    misfit_examples: z.array(z.string().max(80)).max(3),
    examples: z.array(z.string().max(80)).max(3),
    low: z.string().max(80).nullable(),
    high: z.string().max(80).nullable(),
    flag: ColumnFlag.nullable(),
  })
  .meta({ id: 'ColumnProfile' });
export type ColumnProfile = z.infer<typeof ColumnProfile>;

/**
 * Why a sign-in may not be given every row of a table. `part`: PostgreSQL holds it to policies on rows, and they do not
 * plainly let all of them through. `filtered`: a security policy of SQL Server filters them, and only the database knows
 * for whom. `unknown`: the sign-in may not see whether there is such a policy.
 */
export const SIGHTS = ['part', 'filtered', 'unknown'] as const;
export const Sight = z.enum(SIGHTS).meta({ id: 'Sight' });
export type Sight = z.infer<typeof Sight>;

export const TableProfile = z
  .strictObject({
    // Null when the file holds only one table and has no name for it
    name: z.string().min(1).max(200).nullable(),
    rows: count,
    // When `rows` is a database's own estimate, because only a sample was read
    about: z.boolean().optional(),
    // Not there when it is sure to be every row
    sight: Sight.optional(),
    // How many of them the types were worked out from
    looked_at: count,
    heading_row: z.int().min(1).nullable(),
    // Rows with more values than headings
    skipped: count,
    skipped_rows: z.array(z.int().min(1)).max(20),
    shortened: count,
    columns: z.array(ColumnProfile).min(1).max(200),
    first_rows: z.array(z.array(z.string().max(200).nullable()).max(200)).max(10),
  })
  .meta({ id: 'TableProfile' });
export type TableProfile = z.infer<typeof TableProfile>;

/** What was found in a file or a database. */
export const FileProfile = z
  .strictObject({
    kind: z.enum(['csv', 'json', 'xlsx', 'parquet', 'postgres', 'mysql', 'sqlserver', 's3', 'hubspot']),
    separator: Separator.nullable(),
    encoding: Encoding.nullable(),
    // Characters that could not be read
    unread: count,
    tables: z.array(TableProfile).min(1).max(200),
    left_out: z.array(z.strictObject({ name: z.string().max(200), why: z.string().max(200) })).max(200),
    // Whether the sign-in of a database could also change something there
    can_write: z.boolean().optional(),
  })
  .meta({ id: 'FileProfile' });
export type FileProfile = z.infer<typeof FileProfile>;

/** Why something could not be read, in words for the person who added it. It never quotes what is inside. */
export const Refusal = z
  .strictObject({ title: z.string().min(1).max(120), text: z.string().min(1).max(400) })
  .meta({ id: 'Refusal' });
export type Refusal = z.infer<typeof Refusal>;

/** What a person corrected in the preview. */
export const FileChoices = z
  .strictObject({
    separator: Separator.optional(),
    encoding: Encoding.optional(),
    heading_row: z.int().min(1).max(1000).optional(),
  })
  .meta({ id: 'FileChoices' });
export type FileChoices = z.infer<typeof FileChoices>;

export const LookRequest = z
  .strictObject({ do: z.literal('look'), file: FilePass, choices: FileChoices })
  .meta({ id: 'LookRequest' });
export type LookRequest = z.infer<typeof LookRequest>;

/** Exactly one of the two is there. */
export const LookResult = z
  .strictObject({ found: FileProfile.optional(), refused: Refusal.optional() })
  .meta({ id: 'LookResult' });
export type LookResult = z.infer<typeof LookResult>;

/** The most parts one table is split into. A power of two, so that fewer parts are always whole parts put together. */
export const MOST_PARTS = 256;

/** One column as a person confirmed it. A column nobody wants is listed too, so that a new one can be told apart. */
export const ColumnPlan = z
  .strictObject({
    // What it is called here. It stays the same for good, whatever the source does
    name: ColumnName,
    // What the source calls it now, when that is something else (FR-47)
    called: ColumnName.optional(),
    type: ColumnType,
    writing: Writing,
    keep: z.boolean(),
  })
  .meta({ id: 'ColumnPlan' });
export type ColumnPlan = z.infer<typeof ColumnPlan>;

/** What to copy out of one table, and where to (FR-44). */
/**
 * Records that were erased and may not come back (FR-153). Only as keyed hashes, so that the list names nobody. In each
 * column, a row goes when its value has one of these: as it is written in `exact`, or once it is tidied in `tidy` and
 * `near`, unless it is written as one of `allowed`. Those of `near` are only like an erased one, and are counted (FR-176).
 */
export const Blocked = z
  .strictObject({
    key: z.base64().length(44),
    columns: z
      .array(
        z
          .strictObject({
            column: ColumnName,
            exact: z.array(Fingerprint).max(100_000),
            tidy: z.array(Fingerprint).max(100_000),
            near: z.array(Fingerprint).max(100_000),
            allowed: z.array(Fingerprint).max(100_000),
          })
          .meta({ id: 'BlockedColumn' }),
      )
      .min(1)
      .max(200),
  })
  .meta({ id: 'Blocked' });
export type Blocked = z.infer<typeof Blocked>;

export const TablePlan = z
  .strictObject({
    columns: z.array(ColumnPlan).min(1).max(200),
    // Rows are split up by this column, so that one record can be read without the rest
    key: ColumnName.nullable(),
    // The fingerprints of the last copy. A part that is still the same is not written again
    last: z.array(Fingerprint).max(MOST_PARTS),
    // Where each part goes. All of them, because how many are needed is only known at the end
    parts: z.array(FilePass).length(MOST_PARTS),
    blocked: Blocked.optional(),
  })
  .meta({ id: 'TablePlan' });
export type TablePlan = z.infer<typeof TablePlan>;

export const CopyRequest = z
  .strictObject({
    do: z.literal('copy'),
    file: FilePass,
    choices: FileChoices,
    // Which sheet, when there are several
    table: z.string().max(200).nullable(),
    plan: TablePlan,
  })
  .meta({ id: 'CopyRequest' });
export type CopyRequest = z.infer<typeof CopyRequest>;

export const CopiedPart = z
  .strictObject({
    rows: count,
    // Of the rows themselves, so the same rows give the same one whatever order they came in
    fingerprint: Fingerprint,
    // Null when it is the same as last time and was not written
    size: count.nullable(),
  })
  .meta({ id: 'CopiedPart' });
export type CopiedPart = z.infer<typeof CopiedPart>;

/** What the source page says about a column. Of the rows themselves it holds nothing but the latest of their dates. */
export const ColumnStats = z
  .strictObject({
    name: ColumnName,
    blank: count,
    distinct: count,
    more: z.boolean(),
    // Only of a column of dates that has any
    last: Day.nullable().optional(),
  })
  .meta({ id: 'ColumnStats' });
export type ColumnStats = z.infer<typeof ColumnStats>;

export const Copied = z
  .strictObject({
    rows: count,
    // Only the ones that were copied
    columns: z.array(ColumnStats).max(200),
    // Rows with nothing in the key column
    no_key: count,
    skipped: count,
    shortened: count,
    // Values that did not fit the type of their column and are blank in the copy
    misfits: z.array(z.strictObject({ column: ColumnName, count: z.int().min(1) })).max(200),
    // Rows of records that were erased, which are left out, and how many of them are only like one by their ID
    blocked: count.optional(),
    alike: count.optional(),
    // One, two, four and so on up to ${MOST_PARTS}
    parts: z.array(CopiedPart).min(1).max(MOST_PARTS),
  })
  .meta({ id: 'Copied' });
export type Copied = z.infer<typeof Copied>;

/** The columns are no longer the ones that were confirmed (FR-46). */
export const Shape = z
  .strictObject({
    // Wanted and gone
    missing: z.array(ColumnName).max(200),
    // Never seen before, with what they hold
    added: z.array(ColumnProfile).max(200),
  })
  .meta({ id: 'Shape' });
export type Shape = z.infer<typeof Shape>;

/** `copied` or `refused`. With `copied`, `shape` says when columns came or went. Nothing is copied when one is missing. */
export const CopyResult = z
  .strictObject({ copied: Copied.optional(), shape: Shape.optional(), refused: Refusal.optional() })
  .meta({ id: 'CopyResult' });
export type CopyResult = z.infer<typeof CopyResult>;

/** What the last copy was made with, to lay some of its rows beside the ones of now. */
export const COMPARING = {
  plan: z.array(ColumnPlan).min(1).max(200),
  key: ColumnName.nullable(),
  last: z.array(FilePass).max(16),
};
export const CompareRequest = z
  .strictObject({
    do: z.literal('compare'),
    file: FilePass,
    choices: FileChoices,
    table: z.string().max(200).nullable(),
    ...COMPARING,
  })
  .meta({ id: 'CompareRequest' });
export type CompareRequest = z.infer<typeof CompareRequest>;

/**
 * Turns a file into records to be scored and not kept (FR-91). It becomes a `SentLine` for each row, with whatever does
 * not fit its column as a problem of that row.
 */
export const RecordsRequest = z
  .strictObject({
    do: z.literal('records'),
    file: FilePass,
    choices: FileChoices,
    // Which sheet, when there are several
    table: z.string().max(200).nullable(),
    columns: z.array(ColumnPlan).min(1).max(200),
    // The column with the ID
    key: ColumnName,
    // Tables that facts look at. A file says nothing about them
    unmatched: z.array(z.string().max(60)).max(50),
    records: FilePass,
  })
  .meta({ id: 'RecordsRequest' });
export type RecordsRequest = z.infer<typeof RecordsRequest>;
export const RecordsResult = z
  .strictObject({
    found: z
      .strictObject({
        rows: count,
        // Rows with more values than there are headings, and the numbers of the first few
        skipped: count,
        skipped_rows: z.array(count).max(20),
      })
      .optional(),
    refused: Refusal.optional(),
  })
  .meta({ id: 'RecordsResult' });
export type RecordsResult = z.infer<typeof RecordsResult>;

/** Everything a person needs to settle a change (FR-46, FR-47). */
export const Comparison = z
  .strictObject({
    rows: count,
    // Rows that were found in both
    compared: count,
    // Kept columns that are still there: how many values they hold, and how many of those no longer fit
    fits: z.array(z.strictObject({ column: ColumnName, filled: count, misfits: count })).max(200),
    // What is there now, under the names that the source uses
    columns: z.array(ColumnProfile).max(200),
    // A new column that holds the same as a missing one, and in how many of a hundred rows it does
    matches: z
      .array(z.strictObject({ missing: ColumnName, added: ColumnName, share: z.int().min(0).max(100) }))
      .max(200),
  })
  .meta({ id: 'Comparison' });
export type Comparison = z.infer<typeof Comparison>;
export const CompareResult = z
  .strictObject({ found: Comparison.optional(), refused: Refusal.optional() })
  .meta({ id: 'CompareResult' });
export type CompareResult = z.infer<typeof CompareResult>;
