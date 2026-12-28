import { z } from 'zod';
import { FilePass } from './engine.ts';
import { idOf } from './ids.ts';

/** Which record each row of another table belongs to, counted over whole copies (FR-52, FR-113 to FR-117). */
const TableId = idOf('table');
const Column = z.string().min(1).max(80);
const Parts = z.array(FilePass).min(1).max(256);
const count = z.int().min(0);

/** How close a name is to the name of a record. `several`: two or more records have this very name. */
export const Closeness = z.enum(['same', 'close', 'possible', 'several', 'none']).meta({ id: 'Closeness' });
export type Closeness = z.infer<typeof Closeness>;

export const MatchMain = z
  .strictObject({
    parts: Parts,
    id: Column,
    name: Column.nullable(),
    // Columns that could say which record is meant, in this table and in others. The ID is one of them
    keys: z.array(Column).min(1).max(200),
    // The outcome, when it is a yes or no
    outcome: Column.nullable(),
  })
  .meta({ id: 'MatchMain' });
export type MatchMain = z.infer<typeof MatchMain>;
export const MatchTable = z
  .strictObject({
    table: TableId,
    parts: Parts,
    // Columns that could hold one of those keys, and columns that could hold the name. The best one is counted
    ids: z.array(Column).max(200),
    names: z.array(Column).max(200),
    // Where to write every different name with the records it might be, a line of JSON for each
    guesses: FilePass.nullable(),
  })
  .meta({ id: 'MatchTable' });
export type MatchTable = z.infer<typeof MatchTable>;
export const MatchRequest = z
  .strictObject({ do: z.literal('match'), main: MatchMain, tables: z.array(MatchTable).max(50) })
  .meta({ id: 'MatchRequest' });
export type MatchRequest = z.infer<typeof MatchRequest>;

const matched = {
  column: Column,
  main: Column,
  rows: count,
  // Rows that find their record. By name, those whose name is the same as that of one record
  found: count,
  // Whether no record has more than one row, give or take one in twenty
  single: z.boolean(),
};
export const IdMatch = z
  .strictObject({
    ...matched,
    // Rows that only find it once IDs are tidied
    tidied: count,
    // IDs in the main table that belong to more than one record, so nothing is matched to them
    shared: count,
    // IDs in the main table that would become the same as another once tidied. They match exactly or not at all
    clash: count,
  })
  .meta({ id: 'IdMatch' });
export type IdMatch = z.infer<typeof IdMatch>;
/** With more different names than this nobody could look through them, so none are suggested. The reader knows it too. */
export const MOST_NAMES = 200_000;
export const NameMatch = z
  .strictObject({
    ...matched,
    // Different names, exactly as they are written
    names: count,
  })
  .meta({ id: 'NameMatch' });
export type NameMatch = z.infer<typeof NameMatch>;

export const MatchResult = z
  .strictObject({
    // Rows and different IDs of the main table, and rows whose outcome is yes
    main: z.strictObject({ rows: count, records: count, happened: count.nullable() }),
    tables: z.array(z.strictObject({ table: TableId, id: IdMatch.nullable(), name: NameMatch.nullable() })).max(50),
  })
  .meta({ id: 'MatchResult' });
export type MatchResult = z.infer<typeof MatchResult>;

/** One name in the file of guesses, which has them as a list, first to look at first. */
export const NameGuess = z
  .strictObject({
    name: z.string().min(1).max(300),
    rows: z.int().min(1),
    close: Closeness,
    // Closest first. How alike they are is out of a hundred
    records: z
      .array(z.strictObject({ id: z.string().min(1).max(200), name: z.string().max(300), alike: count.max(100) }))
      .max(5),
  })
  .meta({ id: 'NameGuess' });
export type NameGuess = z.infer<typeof NameGuess>;
