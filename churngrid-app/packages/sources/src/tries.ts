import { createHash } from 'node:crypto';
import { Fault } from '@churngrid/contract';
import { and, eq, gt, schema, sql, type Tx } from '@churngrid/db';

const { connectionTries: tries } = schema;
const print = (what: string[]) => createHash('sha256').update(JSON.stringify(what)).digest();
const which = (what: string[]) => eq(tries.what, print(what));

/** How often something was tried lately, for a whole organisation. */
export async function tried(tx: Tx, what: string[]): Promise<{ count: number; until: Date } | undefined> {
  const [row] = await tx
    .select({ count: tries.count, until: tries.until })
    .from(tries)
    .where(and(which(what), gt(tries.until, sql`now()`)));
  return row;
}

/**
 * Counts one more, and gives back how many there are. They are forgotten after `seconds`, counted from the first, or
 * from the latest when `afterLast`.
 */
export async function addTry(tx: Tx, orgId: string, what: string[], seconds: number, afterLast = false) {
  const until = sql`now() + make_interval(secs => ${seconds})`;
  const over = sql`${tries.until} <= now()`;
  const [row] = await tx
    .insert(tries)
    .values({ orgId, what: print(what), count: 1, until })
    .onConflictDoUpdate({
      target: [tries.orgId, tries.what],
      set: {
        count: sql`case when ${over} then 1 else ${tries.count} + 1 end`,
        until: afterLast ? until : sql`case when ${over} then ${until} else ${tries.until} end`,
      },
    })
    .returning({ count: tries.count });
  return row?.count ?? 1;
}

/** For a whole organisation in an hour, so that nobody can look for servers with it. */
const MOST_TESTS = 30;
/** Counts one more test of a connection, unless there were too many. */
export async function countTest(tx: Tx, orgId: string): Promise<void> {
  if ((await addTry(tx, orgId, ['tests'], 3600)) > MOST_TESTS)
    throw new Fault(
      'too-many-requests',
      'Your organisation has tested many connections in the last hour. Try again in an hour.',
      { wait: 3600 },
    );
}

export async function forgetTries(tx: Tx, what: string[]): Promise<void> {
  await tx.delete(tries).where(which(what));
}
