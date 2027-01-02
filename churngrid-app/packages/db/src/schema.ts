import {
  ACTION_KINDS,
  ACTION_OUTCOMES,
  ACTION_STATUSES,
  APPROVED_KINDS,
  CONNECTED,
  type ColumnPlan,
  type CompanyAnswer,
  type DigestSettings,
  type Fact,
  FIRST_ROLES,
  type FileChoices,
  type HubSpotRecord,
  type HubSpotScore,
  type ImpactResult,
  type KeyDays,
  type KeyPermission,
  type MailGroup,
  type Mark,
  type NoticeKind,
  type Refusal,
  ROLES,
  type RowsKept,
  SIGHTS,
  type TableShape,
  type Value,
  type WebhookEvent,
} from '@churngrid/contract';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  integer,
  jsonb,
  pgSchema,
  real,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

/** The tables as TypeScript sees them. The SQL in ../migrations is what makes them. A test keeps the two the same. */
export const churngrid = pgSchema('churngrid');
export const bytes = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' });
export const when = (name: string) => timestamp(name, { withTimezone: true }).notNull();

export const organisations = churngrid.table('organisations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: when('created_at').defaultNow(),
  trustDays: smallint('trust_days').notNull().default(30),
  sessionHours: smallint('session_hours').notNull().default(12),
  firstRole: text('first_role', { enum: FIRST_ROLES }).notNull().default('viewer'),
  /** The first one that was made here. It looks after the installation, and nobody takes that over. */
  runsInstallation: boolean('runs_installation').notNull().default(sql`churngrid.is_first()`),
});

export const workspaces = churngrid.table('workspaces', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  name: text('name').notNull(),
  createdAt: when('created_at').defaultNow(),
  about: text('about').notNull().default(''),
  secondApproval: boolean('second_approval').notNull().default(false),
});

/** Closed, and gone once the 30 days are over. Without a workspace it is the whole organisation. */
export const deletions = churngrid.table('deletions', {
  orgId: text('org_id').notNull(),
  workspaceId: text('workspace_id'),
  person: text('person').notNull(),
  askedAt: when('asked_at').defaultNow(),
  dueAt: when('due_at').default(sql`now() + interval '720 hours'`),
  /** How long the worker has seen it wait, in milliseconds. */
  waited: bigint('waited', { mode: 'number' }).notNull().default(0),
  lookedAt: timestamp('looked_at', { withTimezone: true }),
  /** The run of the worker that counts. */
  lookedBy: text('looked_by'),
  /** From here on it can no longer be cancelled. */
  removingSince: timestamp('removing_since', { withTimezone: true }),
});

export const memberships = churngrid.table('memberships', {
  orgId: text('org_id').notNull(),
  userId: text('user_id').notNull(),
  role: text('role', { enum: ROLES }).notNull(),
  status: text('status', { enum: ['active', 'suspended'] })
    .notNull()
    .default('active'),
  createdAt: when('created_at').defaultNow(),
  source: text('source', { enum: ['invited', 'sso', 'scim'] })
    .notNull()
    .default('invited'),
  byGroup: boolean('by_group').notNull().default(false),
  externalId: text('external_id'),
  names: jsonb('names').notNull().default({}),
  changedAt: when('changed_at').defaultNow(),
  noMail: text('no_mail').array().$type<MailGroup[]>().notNull().default([]),
});
export const scimTokens = churngrid.table('scim_tokens', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  hash: bytes('hash').notNull(),
  prefix: text('prefix').notNull(),
  createdAt: when('created_at').defaultNow(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  /** It came back with a restore, and lets nobody in until an Owner says so. */
  heldAt: timestamp('held_at', { withTimezone: true }),
});
export const scimGroups = churngrid.table('scim_groups', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  name: text('name').notNull(),
  externalId: text('external_id'),
  role: text('role', { enum: ['admin', 'analyst', 'manager', 'viewer'] }),
  createdAt: when('created_at').defaultNow(),
  changedAt: when('changed_at').defaultNow(),
});
export const scimGroupMembers = churngrid.table('scim_group_members', {
  orgId: text('org_id').notNull(),
  groupId: text('group_id').notNull(),
  userId: text('user_id').notNull(),
});

export const domains = churngrid.table('domains', {
  orgId: text('org_id').notNull(),
  name: text('name').notNull(),
  record: text('record').notNull(),
  provedAt: timestamp('proved_at', { withTimezone: true }),
  createdAt: when('created_at').defaultNow(),
});
export const ssoConnections = churngrid.table('sso_connections', {
  orgId: text('org_id').primaryKey(),
  protocol: text('protocol', { enum: ['saml', 'oidc'] }).notNull(),
  name: text('name').notNull(),
  issuer: text('issuer').notNull(),
  entry: text('entry'),
  certificates: text('certificates').array(),
  clientId: text('client_id'),
  secretId: text('secret_id'),
  testedAt: timestamp('tested_at', { withTimezone: true }),
  asksAgain: boolean('asks_again').notNull().default(false),
  isOn: boolean('is_on').notNull().default(false),
  required: boolean('required').notNull().default(false),
  keeper: text('keeper'),
});
export const signOns = churngrid.table('sign_ons', {
  hash: bytes('hash').primaryKey(),
  orgId: text('org_id').notNull(),
  kind: text('kind', { enum: ['sign-in', 'test', 'again'] }).notNull(),
  sessionId: text('session_id'),
  expiresAt: when('expires_at'),
});

export const invitations = churngrid.table('invitations', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  role: text('role', { enum: ROLES }).notNull(),
  invitedBy: text('invited_by').notNull(),
  createdAt: when('created_at').defaultNow(),
  expiresAt: when('expires_at'),
});

export const ledgerEntries = churngrid.table('ledger_entries', {
  orgId: text('org_id').notNull(),
  chain: text('chain').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  at: when('at'),
  type: text('type').notNull(),
  actor: jsonb('actor').notNull(),
  goal: text('goal'),
  text: text('text').notNull(),
  ref: text('ref'),
  detail: jsonb('detail'),
  detailHash: bytes('detail_hash').notNull(),
  detailRemoved: boolean('detail_removed').notNull().default(false),
  prev: bytes('prev').notNull(),
  hash: bytes('hash').notNull(),
});

export const ledgerStarts = churngrid.table('ledger_starts', {
  chain: text('chain').primaryKey(),
  orgId: text('org_id').notNull(),
  /** The last entry that was cleared, and its fingerprint. */
  seq: bigint('seq', { mode: 'number' }).notNull(),
  hash: bytes('hash').notNull(),
  keyVersion: integer('key_version').notNull(),
  signature: bytes('signature').notNull(),
});

export const orgKeys = churngrid.table('org_keys', {
  orgId: text('org_id').notNull(),
  version: integer('version').notNull(),
  wrapped: bytes('wrapped'),
  wrappedBy: text('wrapped_by').notNull(),
  createdAt: when('created_at').defaultNow(),
  destroyedAt: timestamp('destroyed_at', { withTimezone: true }),
});

export const sealedValues = churngrid.table('sealed_values', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  workspaceId: text('workspace_id'),
  purpose: text('purpose').notNull(),
  keyVersion: integer('key_version').notNull(),
  nonce: bytes('nonce').notNull(),
  tag: bytes('tag').notNull(),
  ciphertext: bytes('ciphertext').notNull(),
  createdAt: when('created_at').defaultNow(),
});

export const jobs = churngrid.table('jobs', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  workspaceId: text('workspace_id').notNull(),
  kind: text('kind').notNull(),
  refs: jsonb('refs').notNull().default({}),
  requestKey: text('request_key'),
  actor: jsonb('actor').notNull(),
  status: text('status', { enum: ['waiting', 'running', 'done', 'failed', 'cancelled'] })
    .notNull()
    .default('waiting'),
  stage: text('stage'),
  progress: smallint('progress').notNull().default(0),
  stages: jsonb('stages').notNull().default({}),
  result: jsonb('result'),
  problem: text('problem'),
  tries: integer('tries').notNull().default(0),
  mostTries: integer('most_tries').notNull().default(3),
  cancelAsked: boolean('cancel_asked').notNull().default(false),
  runAfter: when('run_after').defaultNow(),
  lease: text('lease'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  createdAt: when('created_at').defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  doing: text('doing'),
});

export const schedules = churngrid.table('schedules', {
  name: text('name').primaryKey(),
  dueAt: when('due_at').defaultNow(),
  lease: text('lease'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  lastOkAt: timestamp('last_ok_at', { withTimezone: true }),
});

/** What the worker and the backups last said about themselves. Written only by a function of the database. */
export const programs = churngrid.table('programs', {
  name: text('name').primaryKey(),
  release: text('release').notNull(),
  since: when('since'),
  at: when('at'),
  told: jsonb('told').notNull(),
});

/** How far the list outside the database has come, and on which line of its history the two were last compared. */
export const notesKept = churngrid.table('notes_kept', {
  one: boolean('one').primaryKey().default(true),
  last: bigint('last', { mode: 'number' }).notNull().default(0),
  line: text('line'),
});
/** What still has to be written there. The database fills it by itself, with whatever it is about. */
export const notesWaiting = churngrid.table('notes_waiting', {
  id: text('id').primaryKey(),
  seq: bigint('seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
  orgId: text('org_id').notNull(),
  workspaceId: text('workspace_id'),
  kind: text('kind').notNull(),
  ref: text('ref').notNull(),
  body: jsonb('body').$type<Record<string, unknown>>().notNull(),
  at: when('at'),
});
/** What came back with a restore and waits for an Owner. */
export const cameBack = churngrid.table('came_back', {
  orgId: text('org_id').notNull(),
  workspaceId: text('workspace_id'),
  kind: text('kind', { enum: ['member', 'key', 'token', 'erasure', 'notes'] }).notNull(),
  ref: text('ref').notNull(),
  /** What had been done about it before the restore. */
  what: text('what').notNull(),
  detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
  foundAt: when('found_at').defaultNow(),
});

const inWorkspace = { orgId: text('org_id').notNull(), workspaceId: text('workspace_id').notNull() };
export const uploads = churngrid.table('uploads', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  person: text('person').notNull(),
  name: text('name').notNull(),
  size: bigint('size', { mode: 'number' }).notNull(),
  modified: bigint('modified', { mode: 'number' }).notNull(),
  piece: integer('piece').notNull(),
  storage: text('storage').notNull(),
  keyVersion: integer('key_version').notNull(),
  salt: bytes('salt').notNull(),
  status: text('status', { enum: ['sending', 'looking', 'ready', 'refused', 'used'] })
    .notNull()
    .default('sending'),
  look: integer('look').notNull().default(0),
  choices: jsonb('choices').$type<FileChoices>().notNull().default({}),
  jobId: text('job_id'),
  problem: jsonb('problem').$type<Refusal>(),
  createdAt: when('created_at').defaultNow(),
  expiresAt: when('expires_at').default(sql`now() + interval '24 hours'`),
});
export const uploadPieces = churngrid.table('upload_pieces', {
  ...inWorkspace,
  uploadId: text('upload_id').notNull(),
  number: integer('number').notNull(),
  fingerprint: bytes('fingerprint').notNull(),
  receipt: text('receipt'),
});

export const connections = churngrid.table('connections', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  person: text('person').notNull(),
  kind: text('kind', { enum: CONNECTED }).notNull(),
  host: text('host').notNull(),
  port: integer('port').notNull(),
  database: text('database').notNull(),
  /** For files, the ID of a key, or the name of a role that is borrowed. In an accounting system, the company. At
   * Google, the sheet. */
  username: text('username').notNull(),
  region: text('region'),
  folder: text('folder'),
  authority: text('authority'),
  /** Whose approval it is at Google, which can only end all of a person's at once. */
  account: text('account'),
  /** None for a role. For a link it is the link. */
  credential: text('credential'),
  /** What somebody corrected in the preview of a sheet or a link. */
  choices: jsonb('choices').$type<FileChoices>().notNull().default({}),
  status: text('status', { enum: ['testing', 'ready', 'refused', 'used'] })
    .notNull()
    .default('testing'),
  problem: jsonb('problem').$type<{ field: string; refusal: Refusal }>(),
  jobId: text('job_id'),
  createdAt: when('created_at').defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).default(sql`now() + interval '24 hours'`),
  /** For an approval in an accounting system, when to look whether it still stands. */
  checkAt: timestamp('check_at', { withTimezone: true }),
});
/** Somebody is on the way to a service to approve ChurnGrid there, and back. */
export const approvalTrips = churngrid.table('approval_trips', {
  hash: bytes('hash').primaryKey(),
  ...inWorkspace,
  person: text('person').notNull(),
  kind: text('kind', { enum: APPROVED_KINDS }).notNull(),
  createdAt: when('created_at').defaultNow(),
});
export const connectionTries = churngrid.table('connection_tries', {
  orgId: text('org_id').notNull(),
  what: bytes('what').notNull(),
  count: integer('count').notNull(),
  until: when('until'),
});

export const sources = churngrid.table('sources', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  kind: text('kind', { enum: ['file', ...CONNECTED] }).notNull(),
  name: text('name').notNull(),
  detail: text('detail').notNull().default(''),
  settings: jsonb('settings').notNull().default({}),
  status: text('status', { enum: ['syncing', 'ok', 'failed', 'changed'] })
    .notNull()
    .default('syncing'),
  /** `table` is there when rows of that one are hidden, and somebody can say that the others will do. */
  problem: jsonb('problem').$type<Refusal & { table?: string }>(),
  jobId: text('job_id'),
  createdAt: when('created_at').defaultNow(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
  removedAt: timestamp('removed_at', { withTimezone: true }),
  clearedAt: timestamp('cleared_at', { withTimezone: true }),
  connectionId: text('connection_id'),
  /** Read again by itself. Always by hand for a file. */
  every: text('every', { enum: ['hour', 'day', 'week', 'hand'] })
    .notNull()
    .default('hand'),
  dueAt: timestamp('due_at', { withTimezone: true }),
  changed: jsonb('changed').$type<Changed>(),
});
/** Columns are not the ones that were confirmed. What was found is in a file for each table, under its number. */
export interface Changed {
  /** The job that noticed. Whoever settles it says which one they were looking at. */
  job: string;
  tables: { id: string; number: number }[];
  /** For a file, which one it was and which of its sheets. */
  upload?: string;
  as?: string | null;
}
export type Noted = {
  name: string;
  type: ColumnPlan['type'];
  writing: Record<string, boolean>;
  /** Whether it seems to hold something about a person. */
  personal: boolean;
};
export interface Synced {
  copy: string;
  mark: Mark;
  /** When every row was last asked for, and not only those that changed. */
  wholeAt: string;
  /** How many IDs that are only like an erased one were let in by then. Rows of one that came later have to be read again. */
  allowed?: number;
}
export const sourceTables = churngrid.table('source_tables', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  sourceId: text('source_id').notNull(),
  position: integer('position').notNull(),
  name: text('name'),
  label: text('label').notNull(),
  key: text('key'),
  /** Where the next copy can go on from, if the last one is still the one in `copy`. */
  synced: jsonb('synced').$type<Synced>(),
  /** Columns that turned up since and are not copied. */
  added: jsonb('added').$type<Noted[]>().notNull().default([]),
  /** Why the last copy may not have every row. Null when it is sure to have them. */
  sight: text('sight', { enum: SIGHTS }),
  /** Somebody has said that the rows its sign-in may see will do. */
  partly: boolean('partly').notNull().default(false),
});
export const schemaVersions = churngrid.table('schema_versions', {
  ...inWorkspace,
  sourceId: text('source_id').notNull(),
  number: integer('number').notNull(),
  /** The columns of each table, by its ID. */
  tables: jsonb('tables').$type<Record<string, ColumnPlan[]>>().notNull(),
  change: text('change').notNull(),
  person: text('person').notNull(),
  createdAt: when('created_at').defaultNow(),
});
export const snapshots = churngrid.table('snapshots', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  sourceId: text('source_id').notNull(),
  number: integer('number').notNull(),
  shape: integer('shape').notNull(),
  rows: bigint('rows', { mode: 'number' }).notNull(),
  fingerprint: bytes('fingerprint').notNull(),
  /** By the table's ID. `at` is the copy its list of parts is with, which is an earlier one if nothing changed. */
  tables: jsonb('tables').$type<Record<string, { rows: number; fingerprint: string; at: string }>>().notNull(),
  takenAt: when('taken_at').defaultNow(),
  /** The erasures that took rows out of it. */
  erased: text('erased').array().notNull().default([]),
});

export const apiKeys = churngrid.table('api_keys', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  person: text('person').notNull(),
  name: text('name').notNull(),
  start: text('start').notNull(),
  hash: bytes('hash').notNull(),
  can: text('can').array().$type<KeyPermission[]>().notNull(),
  addresses: text('addresses').array().notNull().default([]),
  days: smallint('days').$type<KeyDays>().notNull(),
  createdAt: when('created_at').defaultNow(),
  expiresAt: when('expires_at'),
  replacedAt: timestamp('replaced_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  usedAt: timestamp('used_at', { withTimezone: true }),
  refused: jsonb('refused').$type<Record<string, string>>().notNull().default({}),
});
export const goals = churngrid.table('goals', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  /** How many steps of the setup guide are behind it. Null once it is finished. */
  setup: smallint('setup'),
  createdAt: when('created_at').defaultNow(),
});
export const settingVersions = churngrid.table('setting_versions', {
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  kind: text('kind', { enum: ['question', 'bands', 'policy', 'map', 'recipe'] }).notNull(),
  number: integer('number').notNull(),
  body: jsonb('body').notNull(),
  note: text('note').notNull(),
  fingerprint: bytes('fingerprint').notNull(),
  mapNumber: integer('map_number'),
  person: text('person').notNull(),
  createdAt: when('created_at').defaultNow(),
});
export const settingDrafts = churngrid.table('setting_drafts', {
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  kind: text('kind', { enum: ['map', 'recipe'] }).notNull(),
  body: jsonb('body').notNull(),
  person: text('person').notNull(),
  changedAt: when('changed_at').defaultNow(),
});
export const nameLinks = churngrid.table('name_links', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  mainId: text('main_id').notNull(),
  tableId: text('table_id').notNull(),
  /** Of the main table, its ID, the joined table and its column of names. */
  about: bytes('about').notNull(),
  name: text('name').notNull(),
  record: text('record'),
  person: text('person').notNull(),
  decidedAt: when('decided_at').defaultNow(),
  /** The map versions it belongs to: from the first, up to and without the second. */
  since: integer('since'),
  until: integer('until'),
  /** The draft leaves it out. */
  dropped: boolean('dropped').notNull().default(false),
});
export const matchCounts = churngrid.table('match_counts', {
  ...inWorkspace,
  what: bytes('what').notNull(),
  copies: bytes('copies').notNull(),
  mainId: text('main_id').notNull(),
  tableId: text('table_id').notNull(),
  result: jsonb('result').notNull(),
  countedAt: when('counted_at').defaultNow(),
});
export const recipeAnswers = churngrid.table('recipe_answers', {
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  /** `steps`, `facts` or the number of a step. */
  look: text('look').notNull(),
  what: bytes('what').notNull(),
  day: text('day').notNull(),
  result: jsonb('result').notNull(),
});
export const nameGuesses = churngrid.table('name_guesses', {
  ...inWorkspace,
  what: bytes('what').notNull(),
  position: integer('position').notNull(),
  name: text('name').notNull(),
  rows: bigint('rows', { mode: 'number' }).notNull(),
  close: text('close', { enum: ['same', 'close', 'possible', 'several', 'none'] }).notNull(),
  /** Closest first. `alike` is out of a hundred. */
  records: jsonb('records').$type<{ id: string; name: string; alike: number }[]>().notNull(),
});
export const webhooks = churngrid.table('webhooks', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  /** Only in one that was added before addresses were sealed, until the worker seals it. */
  url: text('url'),
  /** The ID of a sealed value, as the secret is. */
  address: text('address'),
  events: text('events').array().$type<WebhookEvent[]>().notNull(),
  secret: text('secret').notNull(),
  createdAt: when('created_at').defaultNow(),
  pausedAt: timestamp('paused_at', { withTimezone: true }),
  pausedBy: text('paused_by').$type<'hand' | 'failures'>(),
  failures: integer('failures').notNull().default(0),
  holdUntil: timestamp('hold_until', { withTimezone: true }),
});

export const webhookCalls = churngrid.table('webhook_calls', {
  webhookId: text('webhook_id').notNull(),
  eventId: text('event_id').notNull(),
  ...inWorkspace,
  type: text('type').$type<WebhookEvent>().notNull(),
  test: boolean('test').notNull().default(false),
  body: text('body'),
  status: text('status').$type<'waiting' | 'sent' | 'failed'>().notNull().default('waiting'),
  tries: integer('tries').notNull().default(0),
  createdAt: when('created_at').defaultNow(),
  runAt: when('run_at').defaultNow(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  triedAt: timestamp('tried_at', { withTimezone: true }),
  answer: smallint('answer'),
  problem: text('problem'),
});

export const notifications = churngrid.table('notifications', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  userId: text('user_id').notNull(),
  kind: text('kind').$type<NoticeKind>().notNull(),
  ref: text('ref').notNull(),
  /** The question it belongs to, if it belongs to one. */
  goalId: text('goal_id'),
  person: text('person'),
  createdAt: when('created_at').defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
  /** Since when it is put right. */
  overAt: timestamp('over_at', { withTimezone: true }),
  /** When it is emailed next. */
  mailAt: timestamp('mail_at', { withTimezone: true }),
  mailTries: smallint('mail_tries').notNull().default(0),
});

export const digests = churngrid.table('digests', {
  ...inWorkspace,
  goalId: text('goal_id').primaryKey(),
  day: text('day').$type<DigestSettings['day']>().notNull(),
  time: text('time').$type<DigestSettings['time']>().notNull(),
  many: smallint('many').$type<DigestSettings['many']>().notNull(),
  band: text('band').$type<DigestSettings['band']>().notNull(),
  skip: boolean('skip').notNull(),
  names: boolean('names').notNull(),
  /** Null while it is switched off. */
  nextAt: timestamp('next_at', { withTimezone: true }),
});
export const digestPeople = churngrid.table('digest_people', {
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  /** In small letters. */
  manager: text('manager').notNull(),
  /** Null when it is `off`, or whoever it was has left. */
  userId: text('user_id'),
  off: boolean('off').notNull(),
});
export const digestSends = churngrid.table('digest_sends', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  userId: text('user_id').notNull(),
  dueAt: when('due_at'),
  test: boolean('test').notNull().default(false),
  testOf: text('test_of'),
  mailAt: timestamp('mail_at', { withTimezone: true }).defaultNow(),
  mailTries: smallint('mail_tries').notNull().default(0),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  records: integer('records'),
  problem: text('problem').$type<'refused' | 'late' | 'stopped'>(),
});

export const dataChecks = churngrid.table('data_checks', {
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  what: bytes('what').notNull(),
  day: text('day').notNull(),
  result: jsonb('result').notNull(),
});
export const datasets = churngrid.table('datasets', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  questionNumber: integer('question_number').notNull(),
  mapNumber: integer('map_number').notNull(),
  recipeNumber: integer('recipe_number').notNull(),
  /** Of each table, the copies that were looked at. */
  copies: jsonb('copies').$type<{ table: string; copies: { taken: string; at: string }[] }[]>().notNull(),
  result: jsonb('result').notNull(),
  createdAt: when('created_at').defaultNow(),
});
export const STAGES = ['candidate', 'waiting', 'live', 'retired'] as const;
export const modelVersions = churngrid.table('model_versions', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  datasetId: text('dataset_id').notNull(),
  number: integer('number').notNull(),
  stage: text('stage', { enum: STAGES }).notNull().default('candidate'),
  note: text('note').notNull(),
  result: jsonb('result').notNull(),
  person: text('person').notNull(),
  createdAt: when('created_at').defaultNow(),
  /** It learned from a record that was erased. From this day on it may not be put live (FR-154). */
  replaceBy: timestamp('replace_by', { withTimezone: true }),
});
export const promotions = churngrid.table('promotions', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  versionId: text('version_id').notNull(),
  state: text('state', { enum: ['waiting', 'live', 'refused', 'withdrawn'] }).notNull(),
  reason: text('reason').notNull(),
  requestedBy: text('requested_by').notNull(),
  requestedAt: when('requested_at').defaultNow(),
  /** The stage before, which it gets back when it is refused or withdrawn. */
  was: text('was', { enum: ['candidate', 'retired'] }).notNull(),
  decidedBy: text('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  refusal: text('refusal'),
});

export const WHY = ['live', 'sync', 'schedule', 'hand'] as const;
export const runs = churngrid.table('runs', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  versionId: text('version_id').notNull(),
  at: when('at').defaultNow(),
  why: text('why', { enum: WHY }).notNull(),
  person: text('person').notNull(),
  day: text('day').notNull(),
  copied: text('copied').notNull(),
  horizon: integer('horizon').notNull(),
  high: doublePrecision('high').notNull(),
  medium: doublePrecision('medium').notNull(),
  records: integer('records').notNull(),
  highRecords: integer('high_records').notNull(),
  mediumRecords: integer('medium_records').notNull(),
  value: doublePrecision('value'),
  unvalued: integer('unvalued').notNull(),
  startingPoint: doublePrecision('starting_point').notNull(),
  facts: jsonb('facts').$type<Fact[]>().notNull(),
  windows: jsonb('windows').$type<number[]>().notNull(),
  results: jsonb('results').$type<{ fingerprint: string; size: number }>().notNull(),
  rows: jsonb('rows').$type<RowsKept[]>(),
  /** Of each table, the copies that were looked at. */
  copies: jsonb('copies').$type<{ table: string; copies: { taken: string; at: string }[]; sent?: number }[]>(),
  tables: jsonb('tables').$type<TableShape[]>().notNull(),
  before: text('before'),
});
/** The place of the fact in the run, its value, and its push in points. */
export type ShortReason = [number, Value, number];
export const scores = churngrid.table('scores', {
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  runId: text('run_id').notNull(),
  at: when('at'),
  recordId: text('record_id').notNull(),
  /** The same for every way to write one ID. */
  recordLike: integer('record_like').generatedAlwaysAs(sql`churngrid.like_id(record_id)`).notNull(),
  name: text('name'),
  owner: text('owner'),
  rank: integer('rank').notNull(),
  chance: doublePrecision('chance').notNull(),
  soon: doublePrecision('soon'),
  was: doublePrecision('was'),
  money: doublePrecision('money'),
  term: doublePrecision('term'),
  value: doublePrecision('value'),
  reasons: jsonb('reasons').$type<ShortReason[]>().notNull(),
  newlyHigh: boolean('newly_high').notNull(),
});
export const actions = churngrid.table('actions', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  recordId: text('record_id').notNull(),
  kind: text('kind', { enum: ACTION_KINDS }).notNull(),
  note: text('note').notNull().default(''),
  owner: text('owner').notNull(),
  due: text('due').notNull(),
  status: text('status', { enum: ACTION_STATUSES }).notNull().default('todo'),
  outcome: text('outcome', { enum: ACTION_OUTCOMES }),
  doneOn: text('done_on'),
  changes: integer('changes').notNull().default(0),
  chance: doublePrecision('chance').notNull(),
  versionId: text('version_id'),
  person: text('person').notNull(),
  createdAt: when('created_at').defaultNow(),
});
export const LOOKS = ['forecast', 'drift', 'past', 'impact'] as const;
export const watches = churngrid.table('watches', {
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  look: text('look', { enum: LOOKS }).notNull(),
  versionId: text('version_id').notNull(),
  runId: text('run_id').notNull(),
  runAt: when('run_at'),
  day: text('day').notNull(),
  at: when('at').defaultNow(),
  result: jsonb('result').notNull(),
});
export const reportSettings = churngrid.table('report_settings', {
  ...inWorkspace,
  goalId: text('goal_id').primaryKey(),
  names: boolean('names').notNull().default(true),
  /** Null while none is made by the clock. */
  done: text('done'),
});
export const reportPeople = churngrid.table('report_people', {
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  userId: text('user_id').notNull(),
});
export const reports = churngrid.table('reports', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  number: integer('number').notNull(),
  month: text('month').notNull(),
  version: integer('version').notNull(),
  fingerprint: text('fingerprint').notNull(),
  person: text('person').notNull(),
  madeAt: when('made_at').defaultNow(),
  changedAt: timestamp('changed_at', { withTimezone: true }),
  contactDay: date('contact_day'),
  contact: text('contact').$type<ImpactResult['all']['answer']>(),
});
export const outsideServices = churngrid.table('outside_services', {
  ...inWorkspace,
  kind: text('kind', { enum: ['companies', 'jev'] }).notNull(),
  key: text('key').notNull(),
  person: text('person').notNull(),
  createdAt: when('created_at').defaultNow(),
  problem: text('problem', { enum: ['refused', 'away', 'broken', 'limit'] }),
  /** How many are still to be asked about, as the last job left it. */
  leftOver: integer('left_over').notNull().default(0),
  restUntil: timestamp('rest_until', { withTimezone: true }),
  answeredAt: timestamp('answered_at', { withTimezone: true }),
  /** The `answeredAt` that everybody who needs to know has heard of. */
  toldAt: timestamp('told_at', { withTimezone: true }),
  /** In whole pounds, for Jev only. */
  monthlyLimit: integer('monthly_limit'),
});
export const jevAnswers = churngrid.table('jev_answers', {
  ...inWorkspace,
  question: text('question').notNull(),
  note: text('note').notNull(),
  /** Null: it was asked, and there is no answer. */
  value: smallint('value'),
  sure: real('sure'),
  askedAt: when('asked_at').defaultNow(),
});
export const jevSpend = churngrid.table('jev_spend', {
  ...inWorkspace,
  month: date('month').notNull(),
  tokens: bigint('tokens', { mode: 'number' }).notNull(),
});
export const companyAnswers = churngrid.table('company_answers', {
  ...inWorkspace,
  number: text('number').notNull(),
  answer: jsonb('answer').$type<Omit<CompanyAnswer, 'number'>>().notNull(),
  askedAt: when('asked_at').defaultNow(),
  againAt: when('again_at'),
});

export const hubspotTrips = churngrid.table('hubspot_trips', {
  hash: bytes('hash').primaryKey(),
  ...inWorkspace,
  person: text('person').notNull(),
  createdAt: when('created_at').defaultNow(),
});

export const hubspotConnections = churngrid.table('hubspot_connections', {
  ...inWorkspace,
  portalId: bigint('portal_id', { mode: 'number' }).notNull(),
  account: text('account').notNull(),
  person: text('person').notNull(),
  connectedAt: when('connected_at').defaultNow(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  accessUntil: when('access_until'),
  renewAt: when('renew_at'),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  save: boolean('save').notNull().default(false),
});

export const hubspotMaps = churngrid.table('hubspot_maps', {
  ...inWorkspace,
  record: text('record').$type<HubSpotRecord>().notNull(),
  goalId: text('goal_id').notNull(),
  property: text('property').notNull(),
});

export const hubspotCalls = churngrid.table('hubspot_calls', {
  portalId: bigint('portal_id', { mode: 'number' }).notNull(),
  callbackId: text('callback_id').notNull(),
  ...inWorkspace,
  at: when('at').defaultNow(),
  goalId: text('goal_id'),
  record: text('record').$type<HubSpotRecord>(),
  objectId: text('object_id'),
  recordId: text('record_id'),
  answer: jsonb('answer').$type<HubSpotScore>(),
  problem: text('problem'),
  waiting: boolean('waiting').notNull().default(false),
  saving: boolean('saving').notNull().default(false),
  missed: text('missed').$type<'answer' | 'save'>(),
  runAt: timestamp('run_at', { withTimezone: true }),
});

export const retries = churngrid.table('retries', {
  ...inWorkspace,
  person: text('person').notNull(),
  retry: bytes('retry').notNull(),
  at: when('at').defaultNow(),
  asked: bytes('asked').notNull(),
  made: text('made').notNull(),
});
/** What other systems sent about records, until a copy of their table has them. */
export const recordChanges = churngrid.table('record_changes', {
  ...inWorkspace,
  tableId: text('table_id').notNull(),
  recordId: text('record_id').notNull(),
  key: text('key').notNull(),
  given: jsonb('given').$type<Record<string, string | number | boolean | null>>().notNull(),
  size: integer('size').generatedAlwaysAs(sql`octet_length(given::text)`).notNull(),
  at: when('at').defaultNow(),
  times: jsonb('times').$type<Record<string, number>>().notNull(),
  fresh: boolean('fresh').notNull(),
});
/** Records that were sent together. They and their answers are files, and all of it goes after a week. */
export const batches = churngrid.table('batches', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  at: when('at').defaultNow(),
  person: text('person').notNull(),
  route: text('route').notNull(),
  name: text('name'),
  uploadId: text('upload_id'),
  jobId: text('job_id'),
  records: integer('records'),
  result: jsonb('result'),
  problem: text('problem'),
  until: when('until').default(sql`now() + interval '7 days'`),
});

/** One answer that was asked for by itself. The whole of it is in `answer`, as `packages/scores` made it. */
export const singleScores = churngrid.table('single_scores', {
  id: text('id').notNull(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  versionId: text('version_id').notNull(),
  at: when('at'),
  recordId: text('record_id'),
  recordLike: integer('record_like').generatedAlwaysAs(sql`churngrid.like_id(record_id)`),
  person: text('person').notNull(),
  route: text('route').notNull(),
  sent: boolean('sent').notNull(),
  chance: doublePrecision('chance').notNull(),
  answer: jsonb('answer').notNull(),
});

export const privacyRules = churngrid.table('privacy_rules', {
  ...inWorkspace,
  singleDays: integer('single_days').notNull().default(365),
  runMonths: integer('run_months').notNull().default(24),
  copyMonths: integer('copy_months').notNull().default(24),
  trailMonths: integer('trail_months').notNull().default(84),
  /** The sealed key of the hashes in `suppressed_ids`. */
  blocked: text('blocked'),
  /** The day of the last clearing. */
  done: date('done'),
});
export const recordRequests = churngrid.table('record_requests', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  goalId: text('goal_id').notNull(),
  kind: text('kind', { enum: ['export', 'erasure'] }).notNull(),
  state: text('state', { enum: ['looking', 'choosing', 'ready', 'waiting', 'done', 'failed'] })
    .notNull()
    .default('looking'),
  recordId: text('record_id'),
  /** Every way to write the ID that is still somewhere, and which of them somebody said are the same record. */
  alike: jsonb('alike'),
  /** As `packages/privacy` made it. */
  found: jsonb('found'),
  number: integer('number'),
  counts: jsonb('counts'),
  problem: text('problem'),
  person: text('person').notNull(),
  jobId: text('job_id'),
  createdAt: when('created_at').defaultNow(),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
});
/** Keyed hashes of values that meant a record which was erased. */
export const suppressedIds = churngrid.table('suppressed_ids', {
  ...inWorkspace,
  requestId: text('request_id').notNull(),
  tableId: text('table_id').notNull(),
  columnName: text('column_name').notNull(),
  own: boolean('own').notNull(),
  tidied: boolean('tidied').notNull(),
  near: boolean('near').notNull().default(false),
  /** An ID that is only like an erased one, and is somebody else. */
  allowed: boolean('allowed').notNull().default(false),
  hash: bytes('hash').notNull(),
});
/** Copies that are over, while a later one still uses some of their parts. */
export const oldCopies = churngrid.table('old_copies', {
  id: text('id').primaryKey(),
  ...inWorkspace,
  tables: text('tables').array().notNull(),
});
