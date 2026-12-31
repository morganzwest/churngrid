import { Fault, newId } from '@churngrid/contract';
import { and, type Db, desc, eq, schema, sql, type Tx, versionTested } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { over, tell } from '@churngrid/notifications';
import { goal } from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';
import { emit } from '@churngrid/webhooks';
import { hold } from './state.ts';

const { modelVersions, promotions, workspaces } = schema;
type Promotion = typeof promotions.$inferSelect;
type Was = Promotion['was'];

/** One time that somebody put a version live or asked for it, and what came of it. */
export interface Change {
  version: number;
  state: Promotion['state'];
  reason: string;
  person: string;
  at: Date;
  /** When it was live or decided, or withdrawn. */
  ended: Date | null;
  /** Whoever approved or refused it, and why it was refused. */
  decided: { person: string; at: Date } | null;
  refusal: string | null;
}
/** `seen` is the version that was live when the person decided, so that nobody replaces one they have not seen. */
interface Asked {
  goal: string;
  number: number;
  seen: number | null;
}

/** Putting a version live, going back to an old one, and a second person who approves (FR-103 to FR-107). */
export class GoingLive {
  readonly #db: Db;
  readonly #live: (tx: Tx, tenant: Workspace, now: { goal: string; version: string }) => Promise<void>;
  /**
   * `live` is told in the transaction that makes a version live. Whatever follows from it begins there, such as
   * scoring everyone (FR-105).
   */
  constructor(
    o: { db: Db },
    live: (tx: Tx, tenant: Workspace, now: { goal: string; version: string }) => Promise<void>,
  ) {
    this.#db = o.db;
    this.#live = live;
  }

  /**
   * Gives whether it is live, or waits for somebody else. An old version goes live again in the same way (FR-106).
   * `approval` is whether the person was told that somebody else has to approve it, and `untested` whether they
   * confirmed that nobody could test this version (FR-183).
   */
  async put(
    tenant: Workspace,
    form: Asked & { approval: boolean; reason: string; untested?: boolean },
  ): Promise<{ live: boolean }> {
    return this.#turn(tenant, form, async (tx, goalId, version) => {
      const reason = written(
        form.reason,
        8,
        'Write a short reason, at least a few words.',
        version.tested || form.untested ? [] : [{ field: 'untested', message: 'Tick this to confirm it.' }],
      );
      await sameLive(tx, goalId, form.seen);
      if (version.stage === 'live') throw new Fault('not-allowed', 'This version is live already.');
      if (version.stage === 'waiting') throw new Fault('not-allowed', 'This version is waiting for approval already.');
      if (version.quality === 'guessing')
        throw new Fault('not-allowed', 'This version is no better than guessing, so it cannot go live.');
      notOver(version);
      const waits = await secondApproval(tx, tenant);
      if (form.approval && !waits)
        throw new Fault(
          'not-allowed',
          'A second person is no longer asked for here, so this would go live at once. Load the page again, then decide.',
        );
      await tx.insert(promotions).values({
        id: newId('promotion'),
        orgId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        goalId,
        versionId: version.id,
        state: waits ? 'waiting' : 'live',
        reason,
        requestedBy: tenant.actor.id,
        was: version.stage,
        decidedAt: waits ? null : sql`now()`,
      });
      if (waits) {
        await setStage(tx, version.id, 'waiting');
        const kind = version.tested ? 'model.asked' : 'model.asked.untested';
        await tell(tx, tenant, { kind, ref: version.id, goal: goalId, person: tenant.actor.id });
        await say(tx, tenant, goalId, version.number, 'model.requested', 'Approval asked for', confirmed(version));
      } else await this.#switch(tx, tenant, goalId, version, version.stage);
      return { live: !waits };
    });
  }
  async approve(tenant: Workspace, form: Asked): Promise<void> {
    await this.#turn(tenant, form, async (tx, goalId, version) => {
      const asked = await waiting(tx, version.id);
      if (asked.requestedBy === tenant.actor.id)
        throw new Fault('not-allowed', 'A different person has to approve this.');
      await sameLive(tx, goalId, form.seen);
      notOver(version);
      await decide(tx, asked, { state: 'live', decidedBy: tenant.actor.id });
      await answered(tx, tenant, 'model.approved', asked);
      await say(tx, tenant, goalId, version.number, 'model.approved', 'Approved');
      await this.#switch(tx, tenant, goalId, version, asked.was);
    });
  }
  /** The version that is live stays. */
  async refuse(tenant: Workspace, form: { goal: string; number: number; reason: string }): Promise<void> {
    await this.#turn(tenant, form, async (tx, goalId, version) => {
      const refusal = written(form.reason, 1, 'Say why.');
      const asked = await waiting(tx, version.id);
      if (asked.requestedBy === tenant.actor.id)
        throw new Fault('not-allowed', 'This is your own request. You can withdraw it.');
      await decide(tx, asked, { state: 'refused', decidedBy: tenant.actor.id, refusal });
      await answered(tx, tenant, 'model.refused', asked);
      await setStage(tx, version.id, asked.was);
      await say(tx, tenant, goalId, version.number, 'model.refused', 'Refused');
    });
  }
  async withdraw(tenant: Workspace, form: { goal: string; number: number }): Promise<void> {
    await this.#turn(tenant, form, async (tx, goalId, version) => {
      const asked = await waiting(tx, version.id);
      if (asked.requestedBy !== tenant.actor.id)
        throw new Fault('not-allowed', 'Only the person who asked can withdraw this. You can refuse it.');
      await decide(tx, asked, { state: 'withdrawn' });
      await over(tx, version.id);
      await setStage(tx, version.id, asked.was);
      await say(tx, tenant, goalId, version.number, 'model.withdrawn', 'Request withdrawn for');
    });
  }

  /** Whether each version needs a second person from now on (FR-104). One that waits already still does. */
  async needApproval(tenant: Workspace, form: { on: boolean }): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      const changed = await tx
        .update(workspaces)
        .set({ secondApproval: form.on })
        .where(and(eq(workspaces.id, tenant.workspaceId), eq(workspaces.secondApproval, !form.on)))
        .returning({ id: workspaces.id });
      if (changed.length === 0) return;
      await append(tx, tenant, {
        type: 'workspace.changed',
        text: form.on
          ? 'A second person has to approve each version now'
          : 'A version no longer needs a second person to approve it',
        detail: { before: !form.on, after: form.on },
      });
    });
  }

  /** In one transaction, so that every score uses either the old version or the new one (FR-105). */
  async #switch(tx: Tx, tenant: Workspace, goalId: string, version: Version, was: Was) {
    const { id, number, tested } = version;
    const [before] = await tx
      .update(modelVersions)
      .set({ stage: 'retired' })
      .where(and(eq(modelVersions.goalId, goalId), eq(modelVersions.stage, 'live')))
      .returning({ number: modelVersions.number });
    await setStage(tx, id, 'live');
    await append(tx, tenant, {
      type: 'model.live',
      // The reason itself may name a client, so it stays with the version (FR-112)
      text: `Version ${number} is live${was === 'retired' ? ' again' : ''}, with a written reason${confirmed(version)}`,
      goal: goalId,
      ref: `Version ${number}`,
      detail: { before: before?.number ?? null, after: number },
    });
    await emit(tx, tenant, { type: 'model.live', goal: goalId, data: { model_version: number, model_tested: tested } });
    await this.#live(tx, tenant, { goal: goalId, version: id });
  }
  /** Two people who press at once take turns, and the second sees what the first has done. */
  async #turn<T>(
    tenant: Workspace,
    form: { goal: string; number: number },
    work: (tx: Tx, goalId: string, version: Version) => Promise<T>,
  ): Promise<T> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      await hold(tx, id);
      const [version] = await tx
        .select({
          id: modelVersions.id,
          number: modelVersions.number,
          stage: modelVersions.stage,
          replaceBy: modelVersions.replaceBy,
          quality: sql<string>`${modelVersions.result} #>> '{methods,0,quality}'`,
          tested: versionTested,
        })
        .from(modelVersions)
        .where(and(eq(modelVersions.goalId, id), eq(modelVersions.number, form.number)));
      if (!version) throw new Fault('not-found', 'This version is no longer here. Load the page again.');
      return work(tx, id, version);
    });
  }
}
type Version = Pick<typeof modelVersions.$inferSelect, 'id' | 'number' | 'stage' | 'replaceBy'> & {
  quality: string;
  tested: boolean;
};
/** For the audit trail (FR-183). */
const confirmed = ({ tested }: Version) => (tested ? '' : '. Nobody could test it, and that was confirmed');
/** It learned from a record that was erased, and the time to replace it is over (FR-154). */
function notOver({ replaceBy }: Version): void {
  if (replaceBy && replaceBy <= new Date())
    throw new Fault(
      'not-allowed',
      'This version learned from a record that was erased more than 30 days ago, so it cannot go live any more. Train a new one.',
    );
}

export async function secondApproval(tx: Tx, { workspaceId }: Workspace): Promise<boolean> {
  const [row] = await tx
    .select({ on: workspaces.secondApproval })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return row?.on ?? false;
}
/** Newest first, of one question or of one version. */
export async function changesOf(tx: Tx, goalId: string, version?: number, most = 100): Promise<Change[]> {
  const rows = await tx
    .select({ asked: promotions, version: modelVersions.number })
    .from(promotions)
    .innerJoin(modelVersions, eq(modelVersions.id, promotions.versionId))
    .where(and(eq(promotions.goalId, goalId), version === undefined ? undefined : eq(modelVersions.number, version)))
    .orderBy(desc(sql`coalesce(${promotions.decidedAt}, ${promotions.requestedAt})`), desc(promotions.id))
    .limit(most);
  return rows.map(({ asked, version }) => ({
    version,
    state: asked.state,
    reason: asked.reason,
    person: asked.requestedBy,
    at: asked.requestedAt,
    ended: asked.decidedAt,
    decided: asked.decidedBy && asked.decidedAt ? { person: asked.decidedBy, at: asked.decidedAt } : null,
    refusal: asked.refusal,
  }));
}

async function sameLive(tx: Tx, goalId: string, seen: number | null): Promise<void> {
  const [now] = await tx
    .select({ number: modelVersions.number })
    .from(modelVersions)
    .where(and(eq(modelVersions.goalId, goalId), eq(modelVersions.stage, 'live')));
  if ((now?.number ?? null) !== seen)
    throw new Fault(
      'not-allowed',
      now
        ? `Version ${now.number} went live after you opened this page. Look at it, then decide again.`
        : 'The live version has changed since you opened this page. Load it again.',
    );
}
async function waiting(tx: Tx, versionId: string): Promise<Promotion> {
  const [asked] = await tx
    .select()
    .from(promotions)
    .where(and(eq(promotions.versionId, versionId), eq(promotions.state, 'waiting')));
  if (!asked) throw new Fault('not-allowed', 'Nobody is waiting for an answer about this version any more.');
  return asked;
}
const decide = (
  tx: Tx,
  { id }: Promotion,
  how: Pick<typeof promotions.$inferInsert, 'state' | 'decidedBy' | 'refusal'>,
) =>
  tx
    .update(promotions)
    .set({ ...how, decidedAt: sql`now()` })
    .where(eq(promotions.id, id));
/** Whoever asked is told, and nobody else needs to decide any more. */
async function answered(tx: Tx, tenant: Workspace, kind: 'model.approved' | 'model.refused', asked: Promotion) {
  await over(tx, asked.versionId);
  const { versionId: ref, goalId: goal, requestedBy: to } = asked;
  await tell(tx, tenant, { kind, ref, goal, to, person: tenant.actor.id });
}
const setStage = (tx: Tx, id: string, stage: Version['stage']) =>
  tx.update(modelVersions).set({ stage }).where(eq(modelVersions.id, id));

/** The reason is free text and may hold a name, so the trail only says where to read it (FR-112). */
const say = (
  tx: Tx,
  tenant: Workspace,
  goalId: string,
  number: number,
  type: 'model.requested' | 'model.approved' | 'model.refused' | 'model.withdrawn',
  what: string,
  more = '',
) => append(tx, tenant, { type, text: `${what} version ${number}${more}`, goal: goalId, ref: `Version ${number}` });

/** Beside `others`, so that everything that needs changing is said at once. */
function written(given: string, least: number, short: string, others: { field: string; message: string }[] = []) {
  const reason = given.trim();
  // As the database counts, for which an emoji is one and not two
  const { length } = [...reason];
  const message = length < least ? short : length > 400 ? 'Use at most 400 characters.' : null;
  const errors = [...(message ? [{ field: 'reason', message }] : []), ...others];
  if (errors.length > 0) throw new Fault('the-form-has-problems', 'Some of this needs changing.', { errors });
  return reason;
}
