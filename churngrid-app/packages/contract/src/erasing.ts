import { z } from 'zod';
import { FilePass, Fingerprint, Value } from './engine.ts';
import { ColumnName } from './reading.ts';

/** The shortest and the longest that each kind of data can be kept (FR-151). */
export const KEEP_LIMITS = {
  singleDays: [30, 1095],
  runMonths: [3, 84],
  copyMonths: [3, 84],
  trailMonths: [12, 120],
} as const satisfies Record<string, readonly [number, number]>;
/** What an erasure is called wherever people see it (FR-153). It names nobody. */
export const erasureName = (number: number | null) => `ERA-${String(number ?? 0).padStart(3, '0')}`;

/** Finding everything about one record in the files, and taking it out of them (FR-152, FR-153). */
const count = z.int().min(0);
/** A key can be as long as a text. One that is not an ID at all is still found exactly. */
const Text = z.string().min(1).max(4000);
export const MOST_VALUES = 20_000;
const MOST_NOTES = 200_000;
/** Files in one request. A table with more is asked about several times. */
export const MOST_FILES = 256;

/** Values of one column that mean the record. `tidy` are IDs once they are tidied (FR-114). */
export const Meant = z
  .strictObject({
    column: ColumnName,
    exact: z.array(Text).max(MOST_VALUES),
    tidy: z.array(Text).max(MOST_VALUES),
  })
  .meta({ id: 'Meant' });
export type Meant = z.infer<typeof Meant>;

/**
 * What some rows of a table have in some of its columns. Asked twice: first for their values, and then, with those, for
 * the ones that any other row has too. Nothing is ever matched by a value that is shared.
 */
export const TraceRequest = z
  .strictObject({
    do: z.literal('trace'),
    parts: z.array(FilePass).min(1).max(MOST_FILES),
    // A row is one of them when any of these fits
    meant: z.array(Meant).min(1).max(200),
    // The ID, the name, and whichever columns other tables are joined by
    columns: z.array(ColumnName).max(200),
    known: z.array(Meant).max(200),
  })
  .meta({ id: 'TraceRequest' });
export type TraceRequest = z.infer<typeof TraceRequest>;
export const TraceResult = z
  .strictObject({
    rows: count,
    // Their own values, and with `known` those of others as well
    own: z.array(Meant).max(200),
    shared: z.array(Meant).max(200),
  })
  .meta({ id: 'TraceResult' });
export type TraceResult = z.infer<typeof TraceResult>;

export const EraseRequest = z
  .strictObject({
    do: z.literal('erase'),
    files: z
      .array(
        z
          .strictObject({
            file: FilePass,
            // Where the file goes without those rows, which is its own place. Null only to look
            into: FilePass.nullable(),
            // How many rows it should have. With another number, an earlier try has been here already
            rows: count.nullable(),
          })
          .meta({ id: 'EraseFile' }),
      )
      .min(1)
      .max(MOST_FILES),
    // The column that rows are in the order of
    key: z.string().max(200).nullable(),
    // A row goes when any of these fits
    meant: z.array(Meant).max(200),
    // Columns whose values in those rows are wanted, for what was kept about them elsewhere
    tell: z.array(ColumnName).max(200),
    // Columns with notes. Only the fingerprint that answers about a note are kept under comes back, never the text
    notes: z.array(ColumnName).max(200),
    // How many different rows are wanted as they are, from the first files on
    show: count.max(10_000),
  })
  .meta({ id: 'EraseRequest' });
export type EraseRequest = z.infer<typeof EraseRequest>;
export const EraseResult = z
  .strictObject({
    files: z
      .array(
        z
          .strictObject({
            rows: count,
            erased: count,
            // Of the rows that are left. Null when nothing is different
            fingerprint: Fingerprint.nullable(),
            // The file that was written
            written: z.strictObject({ fingerprint: Fingerprint, size: count }).meta({ id: 'WrittenFile' }).nullable(),
          })
          .meta({ id: 'ErasedFile' }),
      )
      .max(MOST_FILES),
    told: z
      .array(
        z.strictObject({ column: ColumnName, values: z.array(z.string()).max(MOST_VALUES) }).meta({ id: 'ToldColumn' }),
      )
      .max(200),
    notes: z.array(z.string().regex(/^[0-9a-f]{16}$/)).max(MOST_NOTES),
    shown: z
      .array(z.strictObject({ file: count, row: z.record(z.string(), Value) }).meta({ id: 'ShownRow' }))
      .max(10_000),
    // There were more different rows than are shown
    cut: z.boolean(),
  })
  .meta({ id: 'EraseResult' });
export type EraseResult = z.infer<typeof EraseResult>;

/**
 * Every way in which some files write an ID, for a person to say which of them mean the same record (FR-175). Each with the
 * last name beside it, and the first and the last of the files that have it, which come in the order of time.
 */
export const AlikeRequest = z
  .strictObject({
    do: z.literal('alike'),
    files: z.array(FilePass).min(1).max(MOST_FILES),
    meant: Meant,
    name: ColumnName.nullable(),
  })
  .meta({ id: 'AlikeRequest' });
export type AlikeRequest = z.infer<typeof AlikeRequest>;
export const AlikeResult = z
  .strictObject({
    found: z
      .array(
        z.strictObject({ id: Text, name: z.string().nullable(), first: count, last: count }).meta({ id: 'AlikeId' }),
      )
      .max(MOST_VALUES),
  })
  .meta({ id: 'AlikeResult' });
export type AlikeResult = z.infer<typeof AlikeResult>;

/** A dataset without one record. Its fingerprint is worked out by whoever made it. */
export const DatasetEraseRequest = z
  .strictObject({
    do: z.literal('erase'),
    file: FilePass,
    into: FilePass,
    ids: z.array(Text).min(1).max(MOST_VALUES),
  })
  .meta({ id: 'DatasetEraseRequest' });
export type DatasetEraseRequest = z.infer<typeof DatasetEraseRequest>;
export const DatasetEraseResult = z
  .strictObject({
    erased: count,
    fingerprint: Fingerprint,
    size: count,
    rows: count,
    records: count,
    outcomes: count,
  })
  .meta({ id: 'DatasetEraseResult' });
export type DatasetEraseResult = z.infer<typeof DatasetEraseResult>;
