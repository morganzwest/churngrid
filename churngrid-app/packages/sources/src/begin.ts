import { Fault } from '@churngrid/contract';
import { and, eq, isNull, ne, schema, sql, type Tx } from '@churngrid/db';
import { enqueue, type Json } from '@churngrid/queue';
import type { Workspace } from './parts.ts';

const { sources } = schema;
type Changed = (typeof sources.$inferSelect)['changed'];

/**
 * Takes a source for one copy, so that two are never made at once (FR-45). Whatever had to be settled is forgotten and
 * given back, because this copy looks at everything again.
 */
export async function claim(tx: Tx, id: string): Promise<Changed> {
  const [before] = await tx.select({ changed: sources.changed }).from(sources).where(eq(sources.id, id)).for('update');
  const free = await tx
    .update(sources)
    .set({ status: 'syncing', problem: null, changed: null })
    .where(and(eq(sources.id, id), ne(sources.status, 'syncing'), isNull(sources.removedAt)))
    .returning({ id: sources.id });
  if (!before || !free[0]) throw busy();
  return before.changed;
}
export async function copy(tx: Tx, tenant: Workspace, source: string, refs: Record<string, Json> = {}): Promise<void> {
  const jobId = await enqueue(tx, tenant, { kind: 'copy', refs: { source, ...refs }, mostTries: 4 });
  await tx.update(sources).set({ jobId }).where(eq(sources.id, source));
}
export async function copyNow(tx: Tx, tenant: Workspace, id: string, refs: Record<string, Json> = {}): Promise<void> {
  await claim(tx, id);
  await copy(tx, tenant, id, refs);
}
export const busy = () => new Fault('not-allowed', 'This source is being copied. Wait until it has finished.');

export type Every = (typeof sources.$inferSelect)['every'];
export const EVERY: Record<Every, string> = {
  hour: 'every hour',
  day: 'daily at 02:00',
  week: 'weekly, on Monday at 02:00',
  hand: 'by hand only',
};
/** Two in the morning where the people are, in summer and in winter. */
const HERE = sql.raw("at time zone 'Europe/London'");

/** When it is due after this moment. Days and weeks turn over at 02:00. */
export function nextDue(every: Every) {
  if (every === 'hand') return null;
  if (every === 'hour') return sql`now() + interval '1 hour'`;
  const [unit, next] = every === 'day' ? ['day', '1 day 2 hours'] : ['week', '7 days 2 hours'];
  return sql`(date_trunc(${unit}::text, now() ${HERE} - interval '2 hours') + ${next}::interval) ${HERE}`;
}
