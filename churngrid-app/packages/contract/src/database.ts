import { z } from 'zod';
import { FilePass } from './engine.ts';
import { COMPARING, CompareResult, CopyResult, FileProfile, Sight, TablePlan } from './reading.ts';

export const DATABASES = ['postgres', 'mysql', 'sqlserver'] as const;
export type DatabaseKind = (typeof DATABASES)[number];
/** Where a server of each kind usually listens. */
export const PORTS: Record<DatabaseKind, number> = { postgres: 5432, mysql: 3306, sqlserver: 1433 };

/**
 * What a source can sign in to: a database, a bucket at Amazon S3 or a service that speaks like it, or the HubSpot
 * account that the workspace is connected to.
 */
export const SIGN_INS = [...DATABASES, 's3', 'hubspot'] as const;
export type SignInKind = (typeof SIGN_INS)[number];

/** Accounting systems, by their names. Somebody approves ChurnGrid over there, and no password is ever typed (FR-139). */
export const BOOKS = { xero: 'Xero', quickbooks: 'QuickBooks Online', sage: 'Sage Accounting' } as const;
export type BooksKind = keyof typeof BOOKS;
export const BOOKS_KINDS = Object.keys(BOOKS) as [BooksKind, ...BooksKind[]];
export const isBooks = (kind: string): kind is BooksKind => Object.hasOwn(BOOKS, kind);
/** Everything that is approved over there in that way. A spreadsheet is no accounting system, and any table fits in it. */
export const APPROVED = { ...BOOKS, sheets: 'Google Sheets' } as const;
export type ApprovedKind = keyof typeof APPROVED;
export const APPROVED_KINDS = Object.keys(APPROVED) as [ApprovedKind, ...ApprovedKind[]];
export const isApproved = (kind: string): kind is ApprovedKind => Object.hasOwn(APPROVED, kind);
/** What gives a whole file each time, which is read like one that somebody uploads. */
export const isFetched = (kind: string): kind is 'sheets' | 'link' => kind === 'sheets' || kind === 'link';
/** Every kind of source that is copied by itself. */
export const CONNECTED = [...SIGN_INS, ...APPROVED_KINDS, 'link'] as const;

/** What one job needs to sign in there, for a few minutes. It is never written down. */
export const DatabasePass = z
  .strictObject({
    kind: z.enum(SIGN_INS),
    host: z.string().min(1).max(253),
    port: z.int().min(1).max(65_535),
    // The bucket, for files. The user is then the ID of a key, and the password its secret. For HubSpot it is the number
    // of the account, and the password an access token
    database: z.string().min(1).max(128),
    user: z.string().min(1).max(128),
    password: z.string().min(1).max(4000),
    bucket: z
      .strictObject({
        region: z.string().min(1).max(40),
        // Everything whose name begins with this. Empty, or ending in a stroke
        folder: z.string().max(500),
        // With a role that was lent for a while
        session: z.string().max(4000).nullable(),
      })
      .optional(),
    // Another certificate its owner trusts, for a database that signs its own
    authority: z.string().max(20_000).nullable(),
    // The only way out, and a token that opens this one address
    guard: z.url().max(400),
    token: z.string().max(4000),
  })
  .meta({ id: 'DatabasePass' });
export type DatabasePass = z.infer<typeof DatabasePass>;

/** How far a connection got before it failed (FR-33). The words for a person are the app's, never the database's. */
export const ConnectProblem = z
  .enum([
    'name-not-found',
    'address-refused',
    'no-answer',
    'not-encrypted',
    'certificate-refused',
    'sign-in-refused',
    'no-such-database',
    'too-many-connections',
    'busy',
    'not-let-in',
    'sent-elsewhere',
    'nothing-readable',
    // Rules on the rows of a table keep some of them from this sign-in, and nobody has said that a part will do
    'hidden-rows',
    'may-not-read',
    'wrong-region',
    'too-many-files',
    // A role that anybody could have ChurnGrid use. Only the app says this one
    'open-to-anyone',
    // This workspace is not connected to HubSpot, or to another account now
    'not-connected',
    // A page for people where a file was expected, such as one to sign in on. Only the app says this one too
    'web-page',
    'broken-off',
  ])
  .meta({ id: 'ConnectProblem' });
export type ConnectProblem = z.infer<typeof ConnectProblem>;

export const ConnectRequest = z
  .strictObject({ do: z.literal('connect'), database: DatabasePass })
  .meta({ id: 'ConnectRequest' });
export type ConnectRequest = z.infer<typeof ConnectRequest>;

/** One of `found` and `failed`. */
export const ConnectResult = z
  .strictObject({ found: FileProfile.optional(), failed: ConnectProblem.optional() })
  .meta({ id: 'ConnectResult' });
export type ConnectResult = z.infer<typeof ConnectResult>;

/**
 * How far a column that says when a row was last changed had come. As the database writes it. For files it is the moment
 * the newest was written, and a fingerprint of the list of them all.
 */
export const Mark = z.strictObject({ column: z.string().max(128), until: z.string().max(80) }).meta({ id: 'Mark' });
export type Mark = z.infer<typeof Mark>;

export const TableCopyRequest = z
  .strictObject({
    do: z.literal('copy-table'),
    database: DatabasePass,
    // As the catalogue calls it. Looked up there again, and never put into a question as it is (FR-36)
    table: z.string().min(1).max(200),
    // Somebody has said that the rows this sign-in may see will do
    partly: z.boolean().optional(),
    plan: TablePlan,
    // The last copy, when only the rows that changed since then need to be asked for
    since: z
      .strictObject({
        mark: Mark,
        parts: z.array(FilePass).min(1).max(256),
        // Rows of erased records that the last copy left out, and how many are only like one. The table still has them
        blocked: z.int().min(0).optional(),
        alike: z.int().min(0).optional(),
      })
      .nullable(),
  })
  .meta({ id: 'TableCopyRequest' });
export type TableCopyRequest = z.infer<typeof TableCopyRequest>;

/** What `copy` gives, or the reason the connection failed. */
export const TableCopyResult = CopyResult.extend({
  failed: ConnectProblem.optional(),
  // Where the next copy can go on from. Null for a table that does not say when a row was changed
  mark: Mark.nullable().optional(),
  // Whether every row was asked for, and not only those that changed
  whole: z.boolean().optional(),
  // How many rows came over the connection
  asked: z.int().min(0).optional(),
  // Not there when it is sure to be every row
  sight: Sight.optional(),
}).meta({ id: 'TableCopyResult' });
export type TableCopyResult = z.infer<typeof TableCopyResult>;

export const TableCompareRequest = z
  .strictObject({
    do: z.literal('compare-table'),
    database: DatabasePass,
    table: z.string().min(1).max(200),
    partly: z.boolean().optional(),
    ...COMPARING,
  })
  .meta({ id: 'TableCompareRequest' });
export type TableCompareRequest = z.infer<typeof TableCompareRequest>;
export const TableCompareResult = CompareResult.extend({ failed: ConnectProblem.optional() }).meta({
  id: 'TableCompareResult',
});
export type TableCompareResult = z.infer<typeof TableCompareResult>;
