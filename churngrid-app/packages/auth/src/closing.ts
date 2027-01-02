import {
  and,
  type Db,
  enterWorkspace,
  eq,
  inArray,
  isNull,
  or,
  schema,
  sql,
  type Tenant,
  type Tx,
  wentBack,
} from '@churngrid/db';
import { asPeople, authenticators, users } from '@churngrid/db/people';
import { append } from '@churngrid/ledger';
import { AuthFault, COMPARES, type Core, FORM, type Place } from './core.ts';
import { goneAt } from './gone.ts';
import { NOT_THROUGH } from './organisations.ts';
import { PURPOSE } from './second.ts';

const { deletions, jobs, organisations, workspaces } = schema;
/** For a few people who set an app up at the very moment that their organisation goes. */
const ROUNDS = 10;

const dayOf = (at: Date) =>
  at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });

/**
 * Deleting a workspace or a whole organisation (FR-157). It is closed at once, and an Owner has 30 days to cancel. What
 * removes it then is in `packages/privacy`, except for what has to do with people, which is here.
 */
export class Closing {
  readonly #core: Core;
  constructor(core: Core) {
    this.#core = core;
  }

  /** The workspace that is open, or the whole organisation when none is. */
  async ask(place: Place, form: { name: string }): Promise<void> {
    const { orgId, workspaceId } = place.tenant;
    const whole = workspaceId === undefined;
    // Whoever has taken a provider over could come through it as any Owner
    if (whole && place.session.through) throw new AuthFault('refused', NOT_THROUGH);
    this.#core.recentlyProved(place.session);
    await this.#in(place, async (tx) => {
      const [it] = whole
        ? await tx.select({ name: organisations.name }).from(organisations)
        : await tx.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId));
      if (!it || form.name.trim() !== it.name.trim())
        throw new AuthFault('form', FORM, {
          faults: [{ field: 'name', message: 'Type the name exactly as it is written above.' }],
        });
      // Only these three are for the application to say. The database itself counts the days
      const [made] = await tx.execute(sql`insert into ${deletions} (org_id, workspace_id, person)
        values (${orgId}, ${workspaceId ?? null}, ${place.session.user.id}) on conflict do nothing returning org_id`);
      if (!made)
        throw new AuthFault('refused', `This ${whole ? 'organisation' : 'workspace'} is being deleted already.`);
      await this.#note(
        tx,
        place,
        it.name,
        (it) => `Asked for the ${it} to be deleted in 30 days. It is closed until then`,
      );
      // Whatever runs there stops, as when another worker has taken it over. It goes on if somebody cancels
      await this.#jobs(tx, place, (tx) =>
        tx
          .update(jobs)
          .set({ status: 'waiting', lease: null, leaseUntil: null, tries: sql`greatest(0, ${jobs.tries} - 1)` })
          .where(eq(jobs.status, 'running')),
      );
    });
  }

  /** Opens it again. Nothing has been removed yet. */
  async cancel(place: Place): Promise<void> {
    const { workspaceId } = place.tenant;
    await this.#in(place, async (tx) => {
      const which = workspaceId === undefined ? isNull(deletions.workspaceId) : eq(deletions.workspaceId, workspaceId);
      // Once the removal has begun, the database does not let go of the row
      const [was] = await tx.delete(deletions).where(which).returning({ orgId: deletions.orgId });
      if (!was)
        throw new AuthFault(
          'refused',
          'It is too late to cancel this, or somebody has done so already. Load the page again.',
        );
      await this.#note(tx, place, null, (it) => `Cancelled the deletion of the ${it}. It is open again`);
      // Nobody was to do these until now, so they are not late
      await this.#jobs(tx, place, (tx) =>
        tx
          .update(jobs)
          .set({ runAfter: sql`greatest(${jobs.runAfter}, now())` })
          .where(eq(jobs.status, 'waiting')),
      );
    });
  }

  /** Stops a change to what is closed. People can still look at it, and take with them what they need. */
  async stillOpen(place: Place): Promise<void> {
    const { workspaceId } = place.tenant;
    const [it] = await this.#in(place, async (tx) => {
      // What is found out now could undo the change
      if (await wentBack(tx)) throw new AuthFault('refused', COMPARES);
      return tx
        .select({ whole: isNull(deletions.workspaceId).mapWith(Boolean), gone: goneAt })
        .from(deletions)
        .where(or(isNull(deletions.workspaceId), eq(deletions.workspaceId, workspaceId ?? '')))
        .orderBy(sql`${deletions.workspaceId} nulls first`)
        .limit(1);
    });
    if (!it) return;
    throw new AuthFault(
      'refused',
      `This ${it.whole ? 'organisation' : 'workspace'} is closed, and will be deleted on ${dayOf(it.gone)}. An Owner can cancel that until then.`,
    );
  }

  /**
   * The end of an organisation whose workspaces are gone. The key of somebody's second step can be sealed with a key of
   * this one, and then opens nothing once that is destroyed. So those who belong to another organisation take it there
   * first. Whoever belongs to none has no use for an account, and it goes too, so that they can begin again one day.
   */
  async remove(tenant: Tenant): Promise<void> {
    for (let round = 0; round < ROUNDS; round++) {
      const there = await this.#db.withTenant(tenant, async (tx) => {
        const next = new Map((await leaving(tx)).map((p) => [p.user_id, p.next_org]));
        const sealed = await asPeople(tx, () =>
          tx.select().from(authenticators).where(eq(authenticators.orgId, tenant.orgId)),
        );
        return sealed.flatMap(({ userId, sealedId }) => {
          const org = next.get(userId);
          return org ? [{ userId, sealedId, org }] : [];
        });
      });
      for (const one of there) await this.#move(tenant, one);
      if (await this.#end(tenant)) return;
    }
    throw new Error('Not every second step could be moved');
  }

  /** Seals it again with the key of another of their organisations. Done twice, the second time finds nothing to do. */
  async #move(from: Tenant, { userId, sealedId, org }: { userId: string; sealedId: string; org: string }) {
    const { vault } = this.#core.o;
    const key = await this.#db.withTenant(from, (tx) => vault.open(tx, from, PURPOSE, sealedId));
    const to: Tenant = { orgId: org, actor: from.actor };
    await this.#db.withTenant(to, async (tx) => {
      const now = await vault.seal(tx, to, PURPOSE, key);
      const moved = await asPeople(tx, () =>
        tx
          .update(authenticators)
          .set({ orgId: org, sealedId: now })
          .where(and(eq(authenticators.userId, userId), eq(authenticators.sealedId, sealedId)))
          .returning({ id: authenticators.userId }),
      );
      // They have just moved to a new phone themselves
      if (!moved[0]) return vault.discard(tx, now);
      const text = 'Sealed the key of someone’s second step with a key of this organisation';
      await append(tx, to, { type: 'security.changed', text, ref: userId });
    });
  }

  /** All of it at once or nothing. False when somebody has set up an app here since. */
  #end(tenant: Tenant): Promise<boolean> {
    return this.#db.withTenant(tenant, async (tx) => {
      await tx.execute(sql`set local statement_timeout = '10min'`);
      // From here on nobody joins it, and nothing more is sealed with its key
      await tx.select({ id: organisations.id }).from(organisations).for('update');
      const before = (await leaving(tx)).map((p) => p.user_id);
      // And none of these joins another organisation, without that being seen below
      await asPeople(tx, () =>
        tx.select({ id: users.id }).from(users).where(inArray(users.id, before)).orderBy(users.id).for('update'),
      );
      const people = await leaving(tx);
      const [stay, go] = [people.filter((p) => p.next_org), people.filter((p) => !p.next_org)].map((all) =>
        all.map((p) => p.user_id),
      ) as [string[], string[]];
      const done = await asPeople(tx, async () => {
        const here = eq(authenticators.orgId, tenant.orgId);
        if (await tx.$count(authenticators, and(here, inArray(authenticators.userId, stay)))) return false;
        await tx.delete(authenticators).where(here);
        return true;
      });
      if (!done) return false;
      await this.#core.o.vault.destroy(tx, tenant);
      const gone = await tx.delete(organisations).where(eq(organisations.id, tenant.orgId)).returning();
      // The database refuses, unless its 30 days are over
      if (!gone.length) throw new Error('This organisation is not being removed');
      await asPeople(tx, () => tx.delete(users).where(inArray(users.id, go)));
      return true;
    });
  }

  get #db(): Db {
    return this.#core.o.db;
  }
  /** Bound to the organisation, also for a workspace, because its own trail goes with it. */
  #in<T>({ tenant: { orgId, actor } }: Place, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#db.withTenant({ orgId, actor }, work);
  }
  /** In the trail of the organisation, and in that of the workspace, for whoever looks there. */
  async #note(tx: Tx, { tenant }: Place, name: string | null, words: (it: string) => string): Promise<void> {
    const { orgId, workspaceId, actor } = tenant;
    const entry = { text: words(workspaceId ? 'workspace' : 'organisation'), detail: name ? { name } : null };
    const type = workspaceId ? 'workspace.changed' : 'org.changed';
    await append(tx, { orgId, actor }, { ...entry, type, ref: workspaceId ?? orgId });
    if (!workspaceId) return;
    await enterWorkspace(tx, workspaceId);
    await append(tx, tenant, { ...entry, type, ref: workspaceId });
  }
  async #jobs(tx: Tx, { tenant }: Place, change: (tx: Tx) => Promise<unknown>): Promise<void> {
    const ids = tenant.workspaceId
      ? [tenant.workspaceId]
      : (await tx.select({ id: workspaces.id }).from(workspaces)).map((w) => w.id);
    for (const id of ids) {
      await enterWorkspace(tx, id);
      await change(tx);
    }
  }
}

const leaving = (tx: Tx) =>
  tx.execute<{ user_id: string; next_org: string | null }>(sql`select * from churngrid.people_leaving()`);
