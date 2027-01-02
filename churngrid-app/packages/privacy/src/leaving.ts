import { randomUUID } from 'node:crypto';
import { asc, type Db, enterWorkspace, eq, schema, sql, type Tenant } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { forgetAll, type Workspace } from '@churngrid/sources';
import type { WithKeeper } from './files.ts';

const { runs, workspaces } = schema;
const SYSTEM = { kind: 'system', id: 'system', route: 'Schedule', address: null } as const;
/** The worker gives one turn ten minutes. What is left then is done in the next. */
const TURN = 5 * 60_000;
/** For one step in the database that takes out a great many rows at once. */
const LONG = sql`set local statement_timeout = '10min'`;

export type LeavingParts = Pick<WithKeeper, 'db' | 'keeper' | 'store' | 'vault' | 'approvals'> & {
  hubspot?: { disconnect(tenant: Workspace): Promise<unknown> } | undefined;
  /** The end of an organisation, which has to do with who people are. */
  people: { remove(tenant: Tenant): Promise<void> };
  /** What a restore may not undo, written down outside the database (issue 3). */
  notes: { write(): Promise<void> };
  log?: (entry: { event: string; org: string; workspace?: string; error?: string }) => void;
  /** Milliseconds by a clock that only ever goes on, whatever the time of day is set to. */
  passed?: () => number;
};

/**
 * Removes what was deleted 30 days ago (FR-157). Each step can be done again, and the row that says what is being deleted
 * goes last, together with the workspace or the organisation. So whatever stopped half way is carried on by the next turn.
 */
export class Leaving {
  readonly #o: LeavingParts;
  /** This run of the worker, whose own clock counts. */
  readonly #me = randomUUID();
  #last: number | undefined;
  constructor(options: LeavingParts) {
    this.#o = options;
  }

  /**
   * Adds what has passed since this worker looked last to everything that waits. Time counts only when both this worker and
   * the database have seen it pass. A clock that is set wrong, or a worker that was off, can only make it later.
   */
  async count(): Promise<void> {
    const now = (this.#o.passed ?? (() => performance.now()))();
    const since = Math.floor(now - (this.#last ?? now));
    await this.#o.keeper.withoutTenant((tx) =>
      tx.execute(sql`select churngrid.deletions_waited(${this.#me}, ${since})`),
    );
    this.#last = now;
  }

  async removeDue(signal?: AbortSignal): Promise<void> {
    const until = AbortSignal.any([AbortSignal.timeout(TURN), ...(signal ? [signal] : [])]);
    const over = await this.#o.keeper.withoutTenant((tx) =>
      tx.execute<{ org_id: string; workspace_id: string | null }>(sql`select * from churngrid.deletions_over()`),
    );
    for (const { org_id: orgId, workspace_id: workspaceId } of over) {
      if (until.aborted) return;
      const what = { org: orgId, ...(workspaceId ? { workspace: workspaceId } : {}) };
      const organisation: Tenant = { orgId, actor: SYSTEM };
      try {
        const done = workspaceId
          ? await this.#removeWorkspace({ ...organisation, workspaceId }, until)
          : await this.#removeOrganisation(organisation, until);
        if (done) this.#o.log?.({ event: workspaceId ? 'workspace-deleted' : 'organisation-deleted', ...what });
      } catch (error) {
        // It must not keep the others waiting. The next turn goes on with it
        this.#o.log?.({ event: 'deletion-failed', ...what, error: error instanceof Error ? error.name : 'unknown' });
      }
    }
  }

  /** From here on nobody can cancel. The database refuses before the 30 days are over. Gives whether it is being removed. */
  async #begin(tenant: Tenant): Promise<boolean> {
    const begun = await this.#o.keeper.withTenant(tenant, async (tx) => {
      const [it] = await tx.execute<{ begun: boolean }>(sql`select churngrid.deletion_begin() as begun`);
      if (it?.begun) {
        // The trail of a workspace says so once it is done. That of an organisation is then gone itself
        if (tenant.workspaceId === undefined)
          await append(tx, tenant, {
            type: 'org.deleted',
            text: 'The 30 days are over. Every workspace, the team and the encryption keys are being removed',
            ref: tenant.orgId,
          });
        return true;
      }
      // Begun by an earlier turn, or cancelled a moment ago
      const [was] = await tx.execute<{ going: boolean }>(
        sql`select exists (select 1 from churngrid.deletions_over() d where d.org_id = ${tenant.orgId}
              and d.workspace_id is not distinct from ${tenant.workspaceId ?? null}) as going`,
      );
      return was?.going === true;
    });
    // Before the first thing goes, so that a backup from before this moment cannot bring it back to life
    if (begun) await this.#o.notes.write();
    return begun;
  }

  async #removeWorkspace(tenant: Workspace, signal: AbortSignal): Promise<boolean> {
    return (await this.#begin(tenant)) && this.#empty(tenant, signal);
  }

  async #removeOrganisation(tenant: Tenant, signal: AbortSignal): Promise<boolean> {
    if (!(await this.#begin(tenant))) return false;
    const all = await this.#o.db.withTenant(tenant, (tx) =>
      tx.select({ id: workspaces.id }).from(workspaces).orderBy(asc(workspaces.id)),
    );
    for (const { id } of all) if (!(await this.#empty({ ...tenant, workspaceId: id }, signal))) return false;
    await this.#o.people.remove(tenant);
    return true;
  }

  /** Everything of one workspace. False when its turn was over first. */
  async #empty(tenant: Workspace, signal: AbortSignal): Promise<boolean> {
    const { db, keeper, store, hubspot } = this.#o;
    // While the keys are still there to do it with
    await forgetAll(this.#o, tenant);
    await hubspot?.disconnect(tenant);
    if (signal.aborted) return false;
    await store.removeWorkspace(tenant);
    // The scores are most of the rows. One run at a time, so that nothing else has to wait for long
    for (;;) {
      if (signal.aborted) return false;
      const gone = await keeper.withTenant(tenant, async (tx) => {
        await tx.execute(LONG);
        const [run] = await tx.select({ id: runs.id }).from(runs).limit(1);
        return run && (await tx.delete(runs).where(eq(runs.id, run.id)).returning({ id: runs.id }));
      });
      if (!gone?.length) break;
    }
    // Something may have been written while the files went
    await store.removeWorkspace(tenant);
    await this.#end(db, tenant);
    return true;
  }

  /** The rest goes in one step with the workspace itself, and the organisation's own trail says so. */
  #end(db: Db, { orgId, workspaceId, actor }: Workspace): Promise<void> {
    return db.withTenant({ orgId, actor }, async (tx) => {
      await tx.execute(LONG);
      const [it] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('update');
      if (!it) return;
      await enterWorkspace(tx, workspaceId);
      const [trail] = await tx.execute<{ seq: string; hash: string }>(
        sql`select seq, encode(hash, 'hex') as hash from churngrid.ledger_forget()`,
      );
      await tx.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await tx.execute(sql`select set_config('app.workspace_id', '', true)`);
      await append(
        tx,
        { orgId, actor },
        {
          type: 'workspace.deleted',
          text: 'Workspace deleted, with its files, its credentials and its own audit trail',
          ref: workspaceId,
          // Enough to tell later whether a copy of its trail is whole
          detail: { name: it.name, entries: Number(trail?.seq ?? 0), last: trail?.hash ?? null },
        },
      );
    });
  }
}
