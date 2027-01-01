import type { ColumnFlag, ColumnType, FileChoices, FileProfile, Refusal, Sight } from '@churngrid/contract';
import { APPROVED, type ApprovedKind } from '@churngrid/contract';
import { CircleAlert, CircleCheck, Refresh, TriangleAlert } from '@churngrid/ui/icons';

/** What the API says about a source. Times arrive as text. */
export interface SourceRow {
  id: string;
  kind: keyof typeof KINDS;
  name: string;
  detail: string;
  status: 'syncing' | 'ok' | 'failed' | 'changed';
  problem: Refusal | null;
  progress: number;
  tables: string[];
  rows: number | null;
  copy: number | null;
  syncedAt: string | null;
}
export interface SourceTable {
  id: string;
  label: string;
  rows: number | null;
  key: string | null;
  columns: {
    name: string;
    type: ColumnType;
    blank: number | null;
    distinct: number | null;
    more: boolean;
    misfits: number;
    examples: string[];
  }[];
  leftOut: string[];
  /** New in the source, and not copied. */
  added: { name: string; type: ColumnType; personal: boolean }[];
  /** Why the last copy may not have every row. */
  sight: Sight | null;
  skipped: number;
  shortened: number;
  blocked: number;
  /** How many of them are only like one by their ID. */
  alike: number;
  later: number;
  /** The questions whose saved data map uses this table, and what of it. */
  usedBy: { goal: string; question: string; columns: string[] }[];
}
interface NewColumn {
  name: string;
  type: ColumnType;
  personal: boolean;
  examples: string[];
}
export interface SourcePage extends Omit<SourceRow, 'tables'> {
  every: keyof typeof EVERY;
  dueAt: string | null;
  /** Nothing can be copied until somebody approves it again, or pastes another link. */
  ended: boolean;
  /** The table that is not copied until somebody says that the rows its sign-in may see will do. */
  hidden: string | null;
  /** What has to be settled before it is copied again. */
  change: {
    id: string;
    tables: {
      id: string;
      label: string;
      compared: number;
      missing: { name: string; type: ColumnType; match: { name: string; share: number } | null }[];
      retyped: { name: string; type: ColumnType; share: number; now: NewColumn }[];
      added: NewColumn[];
    }[];
  } | null;
  tables: SourceTable[];
  copies: {
    id: string;
    number: number;
    at: string;
    rows: number;
    shape: number;
    fingerprint: string;
    erased: number;
  }[];
  shapes: { number: number; change: string; person: string; at: string }[];
}
export interface UploadState {
  id: string;
  name: string;
  status: 'sending' | 'looking' | 'ready' | 'refused' | 'used';
  progress: number;
  choices: FileChoices;
  problem: Refusal | null;
  found: FileProfile | null;
}

export interface Known {
  host: string;
  port: number;
  database: string;
  user: string;
  authority: string;
  region?: string;
  folder?: string;
}
/** What the form for a sign-in is told before it is filled in. */
export interface AboutSignIn {
  addresses: string[];
  /** Whom a role at Amazon has to trust, if this installation can borrow one. */
  trust: { arn: string; externalId: string } | null;
  /** Whether this installation has an app at HubSpot, and the account that the workspace is connected to. */
  hubspot: { app: boolean; connected: { account: string; portal: number } | null };
  now: Known | null;
  /** Where this installation has an app that somebody can approve. */
  apps: ApprovedKind[];
}
export interface ConnectionState {
  id: string;
  name: string;
  status: 'testing' | 'ready' | 'refused' | 'used';
  problem: { field: string; refusal: Refusal } | null;
  found: FileProfile | null;
  choices: FileChoices;
}

export const KINDS = {
  file: 'File',
  postgres: 'PostgreSQL',
  mysql: 'MySQL or MariaDB',
  sqlserver: 'SQL Server',
  s3: 'Amazon S3 or compatible',
  hubspot: 'HubSpot',
  ...APPROVED,
  link: 'CSV from a link',
} as const;
export const EVERY = {
  hour: 'Every hour',
  day: 'Daily at 02:00',
  week: 'Weekly, on Monday at 02:00',
  hand: 'By hand only',
} as const;
export const TYPES: Record<ColumnType, string> = {
  number: 'Number',
  date: 'Date',
  yes_no: 'Yes or no',
  category: 'Category',
  id: 'ID',
  text: 'Text',
  long_text: 'Long text',
  empty: 'Empty',
};
/** Why a column is left out unless somebody ticks it (FR-43). */
export const FLAGS: Record<ColumnFlag, string> = {
  email: 'Email addresses',
  phone: 'Phone numbers',
  person: 'Names of people',
  address: 'Addresses',
  birth: 'Dates of birth',
  card: 'Card numbers',
  national_insurance: 'National insurance numbers',
};
/** What a source page says of a table that may not have every row. */
export const SIGHT: Record<Sight, string> = {
  part: 'This table holds only the rows that its sign-in may see. PostgreSQL may hide others, and then every count and score here leaves them out.',
  filtered:
    'A security policy of SQL Server filters the rows of this table. ChurnGrid cannot tell whether its sign-in is given all of them, so ask whoever runs the database.',
  unknown:
    'ChurnGrid cannot tell whether SQL Server hides rows of this table from its sign-in. Ask whoever runs the database whether a security policy filters them.',
};
export const STATUS = {
  ok: { tone: 'ok', icon: CircleCheck, words: 'Working' },
  syncing: { tone: 'info', icon: Refresh, words: 'Syncing' },
  failed: { tone: 'bad', icon: CircleAlert, words: 'Last sync failed' },
  changed: { tone: 'warn', icon: TriangleAlert, words: 'Changed shape' },
} as const;

/** The questions whose data map uses a source, or one column of a table. */
export const questionsOf = (tables: SourceTable[], column?: string) => [
  ...new Set(
    tables.flatMap((t) =>
      t.usedBy.flatMap((u) => (column === undefined || u.columns.includes(column) ? [`“${u.question}”`] : [])),
    ),
  ),
];
export const number = (n: number) => n.toLocaleString('en-GB');
export const many = (n: number, word: string, words = `${word}s`) => `${number(n)} ${n === 1 ? word : words}`;
/** A share for people. Never "0%" for something that is there, or "100%" for something that is not quite all. */
export function share(part: number, whole: number): string {
  if (!whole || !part) return 'None';
  const percent = (100 * part) / whole;
  if (percent < 1) return 'Under 1%';
  if (percent > 99 && part < whole) return 'Over 99%';
  return `${Math.round(percent)}%`;
}
export function size(bytes: number): string {
  const [unit, word] = bytes >= 1e9 ? [1e9, 'GB'] : bytes >= 1e6 ? [1e6, 'MB'] : [1e3, 'KB'];
  return `${(bytes / unit).toLocaleString('en-GB', { maximumFractionDigits: unit === 1e3 ? 0 : 1 })} ${word}`;
}
