import { bigint, boolean, customType, integer, jsonb, pgSchema, text, timestamp } from 'drizzle-orm/pg-core';

/** The tables as TypeScript sees them. The SQL in ../migrations is what makes them. A test keeps the two the same. */
const churngrid = pgSchema('churngrid');
const bytes = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' });
const when = (name: string) => timestamp(name, { withTimezone: true }).notNull();

export const organisations = churngrid.table('organisations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: when('created_at').defaultNow(),
});

export const workspaces = churngrid.table('workspaces', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  name: text('name').notNull(),
  createdAt: when('created_at').defaultNow(),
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
