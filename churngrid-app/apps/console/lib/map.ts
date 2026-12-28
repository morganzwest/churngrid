import type { Closeness, ColumnType, DataMap, Question } from '@churngrid/contract';

/** What the API says about a data map. Times arrive as text. */
export interface MapPage {
  goal: { id: string; question: Question };
  tables: MapTable[];
  version: { number: number; note: string; person: string; at: string } | null;
  map: DataMap | null;
  /** There was one, and its main table has gone. */
  gone: boolean;
  draft: { person: string; at: string } | null;
  changed: Difference[];
  /** Decisions about names that saving the map leaves out, because they were made for another ID or column. */
  others: number;
  /** By the name of the field, or the ID of a joined table. */
  problems: Record<string, string>;
  main: {
    records: number | null;
    happened: number | null;
    keys: string[];
    examples: Record<string, string[]>;
    against: string[];
  } | null;
  joins: Record<string, { counted: Counted | null }>;
  working: { progress: number; finding: string[] } | null;
  refused: string[];
  problem: string | null;
}
/** One choice of a person. */
export interface Change {
  set: string;
  table?: string;
  column?: string | null;
  kind?: string;
  use?: string;
  on?: boolean;
}
export interface MapTable {
  id: string;
  label: string;
  source: string;
  rows: number;
  columns: { name: string; type: ColumnType }[];
}
export interface Counted {
  rows: number;
  found: number;
  single: boolean;
  tidied: number;
  shared: number;
  names: NameCounts | null;
}
export interface NameCounts {
  yes: number;
  no: number;
  wait: number;
}
export interface Difference {
  setting: string;
  before: string | null;
  after: string | null;
}
export interface NameRow {
  name: string;
  rows: number;
  close: Closeness;
  records: { id: string; name: string }[];
  link: { record: string | null; person: string; at: string } | null;
  /** The name of the record it is linked to. */
  record: string | null;
}
export interface NamesPage {
  /** Sent back with each decision, so that it is only taken for what the person was looking at. */
  about: string;
  counts: NameCounts;
  same: number;
  /** With the words of the search in their name. */
  total: number;
  names: NameRow[];
}
export interface Version {
  number: number;
  note: string;
  person: string;
  at: string;
}
export interface VersionPage extends Version {
  fingerprint: string;
  lines: { setting: string; value: string | null }[];
  differences: Difference[];
}
