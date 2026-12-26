import { ROLES } from '@churngrid/contract';
import { bigint, boolean, customType, integer, jsonb, pgSchema, smallint, text, timestamp } from 'drizzle-orm/pg-core';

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
});

export const workspaces = churngrid.table('workspaces', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  name: text('name').notNull(),
  createdAt: when('created_at').defaultNow(),
  about: text('about').notNull().default(''),
});

export const memberships = churngrid.table('memberships', {
  orgId: text('org_id').notNull(),
  userId: text('user_id').notNull(),
  role: text('role', { enum: ROLES }).notNull(),
  status: text('status', { enum: ['active', 'suspended'] })
    .notNull()
    .default('active'),
  createdAt: when('created_at').defaultNow(),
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
});

export const schedules = churngrid.table('schedules', {
  name: text('name').primaryKey(),
  dueAt: when('due_at').defaultNow(),
  lease: text('lease'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  lastOkAt: timestamp('last_ok_at', { withTimezone: true }),
});
