import { z } from 'zod';
import { FilePass, Fingerprint, Value } from './engine.ts';
import { ColumnName } from './reading.ts';

/** Finding everything about one record in the files, and taking it out of them (FR-152, FR-153). */
const count = z.int().min(0);
/** A key can be as long as a text. One that is not an ID at all is still found exactly. */
const Text = z.string().min(1).max(4000);
const MOST_VALUES = 20_000;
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
 * Which values of the main table mean one record. Asked twice: first for its values, and then, with those, for the ones
 * that another record has too. Nothing is ever matched by a value that two records share.
 */
export const TraceRequest = z
  .strictObject({
    do: z.literal('trace'),
    parts: z.array(FilePass).min(1).max(MOST_FILES),
    id: ColumnName,
    record: Text,
    // The name, and whichever columns other tables are joined by
    columns: z.array(ColumnName).max(200),
    known: z.array(Meant).max(200),
  })
  .meta({ id: 'TraceRequest' });
export type TraceRequest = z.infer<typeof TraceRequest>;
export const TraceResult = z
  .strictObject({
    rows: count,
    // Its own values, and with `known` those of others as well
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
    // How many of the rows themselves are wanted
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
    shown: z
      .array(z.strictObject({ file: count, row: z.record(z.string(), Value) }).meta({ id: 'ShownRow' }))
      .max(10_000),
  })
  .meta({ id: 'EraseResult' });
export type EraseResult = z.infer<typeof EraseResult>;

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
