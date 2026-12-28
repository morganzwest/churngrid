import { Fault } from '@churngrid/contract';
import { and, eq, schema, sql, type Tx } from '@churngrid/db';
import type { Workspace } from '@churngrid/sources';

const { retries } = schema;
/** What another system sends so that it can safely ask again when no answer came (FR-121). */
export interface Retry {
  /** The fingerprint of its Idempotency-Key. */
  key: Uint8Array;
  /** The fingerprint of that and everything it asked for. */
  asked: Uint8Array;
}
/** The same request is being answered twice at once, and the other one was first. */
export class Meanwhile extends Error {}
const old = sql`${retries.at} < now() - interval '24 hours'`;

/** The ID of what this request has made already, if it has. */
export async function madeBefore(tx: Tx, tenant: Workspace, retry: Retry): Promise<string | undefined> {
  const [found] = await tx
    .select({ asked: retries.asked, made: retries.made })
    .from(retries)
    .where(and(eq(retries.person, tenant.actor.id), eq(retries.retry, Buffer.from(retry.key)), sql`not (${old})`));
  if (found && !Buffer.from(found.asked).equals(retry.asked))
    throw new Fault(
      'key-reused',
      'This Idempotency-Key was sent with a different request in the last 24 hours. Use a new one for each request.',
    );
  return found?.made;
}
/** Whether this key has been used, before all of what it is used for is there. */
export async function isKnown(tx: Tx, { actor }: Workspace, key: Retry['key']): Promise<boolean> {
  const its = and(eq(retries.person, actor.id), eq(retries.retry, Buffer.from(key)), sql`not (${old})`);
  return (await tx.$count(retries, its)) > 0;
}
/** In the transaction that makes it, so that there is never one without the other. */
export async function remember(tx: Tx, tenant: Workspace, retry: Retry, made: string): Promise<void> {
  const row = { asked: Buffer.from(retry.asked), made };
  const kept = await tx
    .insert(retries)
    .values({
      ...row,
      orgId: tenant.orgId,
      workspaceId: tenant.workspaceId,
      person: tenant.actor.id,
      retry: Buffer.from(retry.key),
    })
    .onConflictDoUpdate({
      target: [retries.workspaceId, retries.person, retries.retry],
      set: { ...row, at: sql`now()` },
      setWhere: old,
    })
    .returning({ made: retries.made });
  if (kept.length === 0) throw new Meanwhile();
}
