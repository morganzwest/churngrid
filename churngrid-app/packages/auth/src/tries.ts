import { eq, sql, type Tx } from '@churngrid/db';
import { tries } from '@churngrid/db/people';
import { fingerprint } from './secrets.ts';

export interface Limit {
  most: number;
  /** Tries older than this no longer count. */
  within: number;
  lockFor: number;
}
const MINUTE = 60_000;
/** Five wrong passwords or codes (FR-17). Counted by email, so an address nobody has locks in the same way. */
export const PERSON: Limit = { most: 5, within: 24 * 60 * MINUTE, lockFor: 15 * MINUTE };
/** An address that tries many accounts. Higher, because a whole office may share one. */
export const ADDRESS: Limit = { most: 40, within: 15 * MINUTE, lockFor: 15 * MINUTE };

const keyOf = (kind: string, value: string) => fingerprint(`${kind}:${value}`);

/**
 * Counts a try before its answer is known, so that many at the same moment cannot slip past the limit.
 * Gives the time it is locked until, if this one may not go ahead, and whether this was the last one allowed.
 */
export async function count(
  tx: Tx,
  kind: string,
  value: string,
  limit: Limit,
  now: Date,
): Promise<{ lockedUntil?: Date; last: boolean }> {
  const old = new Date(now.getTime() - limit.within).toISOString();
  const lock = new Date(now.getTime() + limit.lockFor).toISOString();
  const at = now.toISOString();
  const [row] = await tx.execute<{ count: number; locked: string | null }>(sql`
    insert into ${tries} as t (key, count, since) values (${keyOf(kind, value)}, 1, ${at}::timestamptz)
    on conflict (key) do update set
      since = case when t.locked_until <= ${at}::timestamptz or t.since < ${old}::timestamptz then ${at}::timestamptz else t.since end,
      count = case when t.locked_until <= ${at}::timestamptz or (t.locked_until is null and t.since < ${old}::timestamptz) then 1 else t.count + 1 end,
      locked_until = case when t.locked_until > ${at}::timestamptz then t.locked_until
                          when t.locked_until is null and t.since >= ${old}::timestamptz and t.count + 1 >= ${limit.most} then ${lock}::timestamptz end
    returning count, locked_until::text as locked`);
  if (!row) throw new Error('The try was not counted');
  if (row.count > limit.most) return { lockedUntil: new Date(row.locked ?? lock), last: false };
  return { last: row.count === limit.most };
}

export const forget = (tx: Tx, kind: string, value: string) =>
  tx.delete(tries).where(eq(tries.key, keyOf(kind, value)));
