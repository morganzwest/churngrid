import { sql } from 'drizzle-orm';
import { bigint, integer, text, timestamp } from 'drizzle-orm/pg-core';
import { bytes, churngrid, when } from './schema.ts';
import type { Tx } from './tenant.ts';

/** Who people are. Only packages/auth may import this file, which `pnpm check` makes sure of. */
export const users = churngrid.table('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  password: text('password'),
  passwordAt: timestamp('password_at', { withTimezone: true }),
  createdAt: when('created_at').defaultNow(),
  seenAt: timestamp('seen_at', { withTimezone: true }),
  mailRefusedAt: timestamp('mail_refused_at', { withTimezone: true }),
});
export const signUps = churngrid.table('sign_ups', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  organisation: text('organisation').notNull(),
  password: text('password').notNull(),
  createdAt: when('created_at').defaultNow(),
});
export const MAIL_KINDS = [
  'confirm',
  'known',
  'reset',
  'locked',
  'changed',
  'protected',
  'recovery',
  'codes',
  'moved',
  'new-codes',
  'passkey',
  'invite',
] as const;
export const mails = churngrid.table('mails', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: MAIL_KINDS }).notNull(),
  userId: text('user_id'),
  signUpId: text('sign_up_id'),
  orgId: text('org_id'),
  invitationId: text('invitation_id'),
  address: text('address'),
  createdAt: when('created_at').defaultNow(),
  runAfter: when('run_after').defaultNow(),
  tries: integer('tries').notNull().default(0),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  sentAt: timestamp('sent_at', { withTimezone: true }),
});
export const links = churngrid.table('links', {
  hash: bytes('hash').primaryKey(),
  kind: text('kind', { enum: ['confirm', 'reset', 'invite'] }).notNull(),
  userId: text('user_id'),
  signUpId: text('sign_up_id'),
  orgId: text('org_id'),
  invitationId: text('invitation_id'),
  expiresAt: when('expires_at'),
  usedAt: timestamp('used_at', { withTimezone: true }),
});
export const sessions = churngrid.table('sessions', {
  id: text('id').primaryKey(),
  hash: bytes('hash').notNull(),
  userId: text('user_id').notNull(),
  strength: text('strength', { enum: ['password', 'full'] }).notNull(),
  device: text('device').notNull(),
  address: text('address'),
  createdAt: when('created_at').defaultNow(),
  seenAt: when('seen_at').defaultNow(),
  expiresAt: when('expires_at'),
  provedAt: timestamp('proved_at', { withTimezone: true }),
  through: text('through'),
});
export const authenticators = churngrid.table('authenticators', {
  userId: text('user_id').notNull(),
  state: text('state', { enum: ['waiting', 'active'] }).notNull(),
  orgId: text('org_id').notNull(),
  sealedId: text('sealed_id').notNull(),
  sessionId: text('session_id'),
  usedStep: bigint('used_step', { mode: 'number' }).notNull().default(0),
  createdAt: when('created_at').defaultNow(),
});
export const recoveryCodes = churngrid.table('recovery_codes', {
  userId: text('user_id').notNull(),
  hash: bytes('hash').notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
});
export const passkeys = churngrid.table('passkeys', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  credentialId: text('credential_id').notNull(),
  publicKey: bytes('public_key').notNull(),
  counter: bigint('counter', { mode: 'number' }).notNull().default(0),
  transports: text('transports').array().notNull().default([]),
  name: text('name').notNull(),
  createdAt: when('created_at').defaultNow(),
  usedAt: timestamp('used_at', { withTimezone: true }),
});
export const challenges = churngrid.table('challenges', {
  hash: bytes('hash').primaryKey(),
  kind: text('kind', { enum: ['add', 'sign-in', 'again'] }).notNull(),
  sessionId: text('session_id'),
  expiresAt: when('expires_at'),
});
export const trustedDevices = churngrid.table('trusted_devices', {
  id: text('id').primaryKey(),
  hash: bytes('hash').notNull(),
  userId: text('user_id').notNull(),
  device: text('device').notNull(),
  createdAt: when('created_at').defaultNow(),
  seenAt: when('seen_at').defaultNow(),
});
export const tries = churngrid.table('tries', {
  key: bytes('key').primaryKey(),
  count: integer('count').notNull(),
  since: when('since'),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
});

/** Takes on the one role that can read these tables, only for the work inside and only in this transaction. */
export async function asPeople<T>(tx: Tx, work: () => Promise<T>): Promise<T> {
  await tx.execute(sql`set local role churngrid_auth`);
  const result = await work();
  // After an error the whole transaction is undone, and the role with it
  await tx.execute(sql`reset role`);
  return result;
}
