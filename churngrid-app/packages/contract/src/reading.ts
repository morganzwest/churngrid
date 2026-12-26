import { z } from 'zod';
import { FilePass } from './engine.ts';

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
const ColumnName = z.string().min(1).max(80);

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

export const TableProfile = z
  .strictObject({
    // Null when the file holds only one table and has no name for it
    name: z.string().min(1).max(200).nullable(),
    rows: count,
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

export const FileProfile = z
  .strictObject({
    kind: z.enum(['csv', 'json', 'xlsx', 'parquet']),
    separator: Separator.nullable(),
    encoding: Encoding.nullable(),
    // Characters that could not be read
    unread: count,
    tables: z.array(TableProfile).min(1).max(200),
    left_out: z.array(z.strictObject({ name: z.string().max(200), why: z.string().max(200) })).max(200),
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
