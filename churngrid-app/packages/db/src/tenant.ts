import { type Actor, idOf } from '@churngrid/contract';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.ts';

const make = (client: postgres.Sql) => drizzle(client, { schema });
type Database = ReturnType<typeof make>;
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Whose data a piece of work may touch, and who asked for it. No workspace means the organisation itself. */
export interface Tenant {
  orgId: string;
  workspaceId?: string;
  actor: Actor;
}

export interface Db {
  /**
   * The only way to reach a tenant table (SEC-2). Everything inside is one transaction. With `oneMoment` it only reads,
   * and sees everything as it was at the start, although a job ends between two of its queries.
   */
  withTenant<T>(tenant: Tenant, work: (tx: Tx) => Promise<T>, how?: { oneMoment: boolean }): Promise<T>;
  /** For work that belongs to nobody, such as anchoring. Every tenant table looks empty in here. */
  withoutTenant<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function connect(url: string, options: { max?: number } = {}): Db {
  const client = postgres(url, {
    max: options.max ?? 10,
    onnotice: () => {},
    connection: {
      application_name: 'churngrid',
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 30_000,
    },
  });
  return overClient(client);
}

/** From here on, this transaction is inside a workspace that it has just made in its own organisation. */
export async function enterWorkspace(tx: Tx, workspaceId: string): Promise<void> {
  await tx.execute(sql`select set_config('app.workspace_id', ${idOf('workspace').parse(workspaceId)}, true)`);
}

/** Whether the workspace or organisation of this transaction is being deleted, by itself or with its organisation. */
export async function isClosed(tx: Tx): Promise<boolean> {
  const [it] = await tx.execute<{ closed: boolean }>(
    sql`select churngrid.closed(churngrid.org_id(), churngrid.workspace_id()) as closed`,
  );
  return it?.closed === true;
}

/** Whether the database went back to an earlier backup, and was not compared yet with what happened since. */
export async function wentBack(tx: Tx): Promise<boolean> {
  const [it] = await tx.execute<{ back: boolean }>(sql`select churngrid.went_back() as back`);
  return it?.back === true;
}

/** Kept apart so that a test can look at the same connection afterwards. Not exported from the package. */
export function overClient(client: postgres.Sql): Db {
  const db = make(client);
  const bound = <T>(orgId: string, workspaceId: string, work: (tx: Tx) => Promise<T>, oneMoment = false) =>
    db.transaction(
      async (tx) => {
        // The third argument limits each setting to this transaction, so a pooled connection cannot leak it
        await tx.execute(
          sql`select set_config('app.org_id', ${orgId}, true), set_config('app.workspace_id', ${workspaceId}, true)`,
        );
        return work(tx);
      },
      oneMoment ? { isolationLevel: 'repeatable read', accessMode: 'read only' } : undefined,
    );
  return {
    withTenant(tenant, work, how) {
      const orgId = idOf('organisation').parse(tenant.orgId);
      const workspaceId = tenant.workspaceId === undefined ? '' : idOf('workspace').parse(tenant.workspaceId);
      return bound(orgId, workspaceId, work, how?.oneMoment);
    },
    withoutTenant: (work) => bound('', '', work),
    close: () => client.end({ timeout: 5 }),
  };
}
