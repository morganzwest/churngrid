import { erasureName, Fault, KEEP_LIMITS, newId } from '@churngrid/contract';
import { and, type Db, desc, eq, inArray, isNotNull, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { cancel, enqueue, job } from '@churngrid/queue';
import { goal, goals, live } from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';
import type { Store } from '@churngrid/storage';
import { rulesOf } from './clear.ts';
import { type Counts, DAYS, ERASE, LOOK, type Request } from './erase.ts';
import type { Found } from './find.ts';
import type { Rules } from './kept.ts';

const { modelVersions, privacyRules, recordRequests, settingVersions } = schema;
const DAY = 86_400_000;

/** One request, for whoever looks at it. The record is only named until it is erased. */
export interface RequestPage {
  id: string;
  kind: Request['kind'];
  state: Request['state'];
  /** Something is still being done for it. */
  working: boolean;
  /** Such as ERA-001, once somebody has confirmed it. */
  name: string | null;
  goal: string;
  question: string;
  noun: string;
  record: string | null;
  found: Found | null;
  counts: Counts | null;
  problem: string | null;
  person: string;
  at: Date;
  ended: Date | null;
  progress: { percent: number; doing: string | null } | null;
}
export interface PrivacyPage {
  /** Something is being erased. */
  working: boolean;
  rules: Rules;
  questions: { id: string; name: string; noun: string }[];
  erasures: RequestPage[];
  /** Versions that learned from an erased record, and by when each has to be replaced (FR-154). */
  versions: { goal: string; question: string; number: number; stage: string; by: Date }[];
}

/** Retention, a copy of everything about one record, and erasing it (15.1 in the plan). */
export class Privacy {
  readonly #o: { db: Db; store: Store };
  constructor(o: { db: Db; store: Store }) {
    this.#o = o;
  }

  async page(tenant: Workspace): Promise<PrivacyPage> {
    return this.#o.db.withTenant(tenant, async (tx) => {
      const questions = await goals(tx);
      const rows = await tx
        .select()
        .from(recordRequests)
        .where(isNotNull(recordRequests.number))
        .orderBy(desc(recordRequests.number))
        .limit(100);
      const versions = await tx
        .select()
        .from(modelVersions)
        .where(isNotNull(modelVersions.replaceBy))
        .orderBy(modelVersions.replaceBy, modelVersions.number);
      return {
        working: rows.some((r) => r.state === 'waiting'),
        rules: await rulesOf(tx),
        questions: questions.map(({ id, question }) => ({ id, name: question.name, noun: question.noun })),
        erasures: await Promise.all(rows.map((r) => shown(tx, r))),
        versions: versions.flatMap(({ goalId, number, stage, replaceBy: by }) =>
          by
            ? [
                {
                  goal: goalId,
                  question: questions.find((q) => q.id === goalId)?.question.name ?? '',
                  number,
                  stage,
                  by,
                },
              ]
            : [],
        ),
      };
    });
  }

  async keepFor(tenant: Workspace, form: Rules): Promise<void> {
    const errors = (Object.keys(KEEP_LIMITS) as (keyof Rules)[]).flatMap((field) => {
      const [least, most] = KEEP_LIMITS[field];
      const unit = field === 'singleDays' ? 'days' : 'months';
      return Number.isInteger(form[field]) && form[field] >= least && form[field] <= most
        ? []
        : [{ field, message: `Between ${least} and ${most.toLocaleString('en-GB')} ${unit}.` }];
    });
    if (errors.length > 0) throw new Fault('the-form-has-problems', 'Some of this needs changing.', { errors });
    await this.#o.db.withTenant(tenant, async (tx) => {
      const before = await rulesOf(tx);
      const { singleDays, runMonths, copyMonths, trailMonths } = form;
      const after: Rules = { singleDays, runMonths, copyMonths, trailMonths };
      if (JSON.stringify(before) === JSON.stringify(after)) return;
      const { orgId, workspaceId } = tenant;
      await tx
        .insert(privacyRules)
        .values({ orgId, workspaceId, ...after })
        .onConflictDoUpdate({ target: [privacyRules.orgId, privacyRules.workspaceId], set: after });
      await append(tx, tenant, {
        type: 'privacy.retention',
        text: 'Changed how long data is kept',
        detail: { before: { ...before }, after: { ...after } },
      });
    });
  }

  /** Begins to look for everything about one record. Nothing changes until somebody confirms. */
  async look(
    tenant: Workspace,
    form: { goal: string; record: string; kind: Request['kind'] },
  ): Promise<{ id: string }> {
    const record = form.record.trim();
    if (record === '' || record.length > 200)
      throw new Fault('the-form-has-problems', 'Some of this needs changing.', {
        errors: [{ field: 'record', message: 'Write the ID as your data has it.' }],
      });
    return this.#o.db.withTenant(tenant, async (tx) => {
      const question = await goal(tx, form.goal);
      await nobodyIsAtIt(tx, question.id, record, 'record');
      const id = newId('recordRequest');
      const { orgId, workspaceId, actor } = tenant;
      const jobId = await enqueue(tx, tenant, { kind: LOOK, refs: { request: id } });
      await tx.insert(recordRequests).values({
        ...{ id, orgId, workspaceId, goalId: question.id, kind: form.kind, recordId: record, jobId, person: actor.id },
      });
      await append(tx, tenant, {
        type: form.kind === 'export' ? 'privacy.exported' : 'record.viewed',
        // Without what was typed, which can be a name. The search writes the ID down once it has found one (FR-112)
        text: `Somebody asked for everything about one ${question.question.noun}`,
        goal: question.id,
      });
      return { id };
    });
  }

  async request(tenant: Workspace, id: string): Promise<RequestPage> {
    return this.#o.db.withTenant(tenant, async (tx) => shown(tx, await here(tx, id)));
  }

  /** Somebody typed the ID, and so said that they mean it (FR-153). From here on nobody can stop it. */
  async confirm(tenant: Workspace, form: { id: string; typed: string }): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const row = await here(tx, form.id, true);
      if (row.kind !== 'erasure' || row.state !== 'ready')
        throw new Fault('not-allowed', 'This was confirmed or closed already. Load the page again.');
      const [saved] = await tx
        .select({ at: sql<string>`max(${settingVersions.createdAt})` })
        .from(settingVersions)
        .where(eq(settingVersions.kind, 'map'));
      // What goes was found by way of the data maps, and has to be what somebody has read
      if (saved?.at && new Date(saved.at) > row.createdAt)
        throw new Fault('not-allowed', 'A data map was saved since this search. Close this and search again.');
      if (form.typed.trim() !== row.recordId)
        throw new Fault('the-form-has-problems', 'Some of this needs changing.', {
          errors: [{ field: 'typed', message: 'This is not the ID. Type it exactly as it is above.' }],
        });
      await nobodyIsAtIt(tx, row.goalId, row.recordId, 'typed');
      // One after the other, so that no two have the same number
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`erasures ${tenant.workspaceId}`}, 0))`);
      const [last] = await tx
        .select({ number: sql<number>`coalesce(max(${recordRequests.number}), 0)::integer` })
        .from(recordRequests);
      const number = (last?.number ?? 0) + 1;
      await start(tx, tenant, row, { number, confirmedAt: sql`now()` });
      await append(tx, tenant, {
        type: 'privacy.erased',
        text: `${erasureName(number)} was confirmed`,
        goal: row.goalId,
        ref: row.recordId,
      });
    });
  }
  /** One that stopped half way goes on where it was. */
  async again(tenant: Workspace, id: string): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const row = await here(tx, id, true);
      if (row.state !== 'failed' || row.number === null || !row.recordId)
        throw new Fault('not-allowed', 'This is not waiting to be started again. Load the page again.');
      await start(tx, tenant, row, { problem: null, endedAt: null });
      await append(tx, tenant, {
        type: 'privacy.erased',
        text: `${erasureName(row.number)} was started again`,
        goal: row.goalId,
        ref: row.recordId,
      });
    });
  }
  /** Nothing of a look stays behind. One that was confirmed stays in the list. */
  async close(tenant: Workspace, id: string): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const row = await here(tx, id, true);
      if (row.number !== null) throw new Fault('not-allowed', 'This was confirmed already.');
      if (row.jobId) await cancel(tx, row.jobId);
      await tx.delete(recordRequests).where(eq(recordRequests.id, id));
    });
    await this.#o.store.remove(tenant, { kind: 'export', request: id });
  }

  /** The file with everything about a record. Whoever takes it is written down (FR-111). */
  async download(tenant: Workspace, id: string): Promise<{ record: string; body: AsyncGenerator<Buffer> }> {
    const record = await this.#o.db.withTenant(tenant, async (tx) => {
      const row = await here(tx, id);
      if (row.kind !== 'export' || row.state !== 'ready' || !row.recordId || Date.now() - row.createdAt.getTime() > DAY)
        throw new Fault('not-found', 'This copy is no longer here. It is only kept for a day. Ask for it again.');
      await append(tx, tenant, {
        type: 'privacy.exported',
        text: 'A copy of everything about one record was downloaded',
        goal: row.goalId,
        ref: row.recordId,
      });
      return row.recordId;
    });
    return { record, body: this.#o.store.read(tenant, { kind: 'export', request: id }) };
  }
}

/**
 * One that stopped half way goes on where it was, and not beside itself. Another question can be about the same records.
 * `field` is where the person is told.
 */
async function nobodyIsAtIt(tx: Tx, goalId: string, record: string, field: 'record' | 'typed'): Promise<void> {
  const about = async (goal: string) => {
    const map = (await live(tx, goal, 'map'))?.body.map;
    return map ? `${map.main} ${map.id}` : goal;
  };
  const open = await tx
    .select()
    .from(recordRequests)
    .where(
      and(
        eq(recordRequests.recordId, record),
        isNotNull(recordRequests.number),
        inArray(recordRequests.state, ['waiting', 'failed']),
      ),
    );
  const mine = await about(goalId);
  let same: Request | undefined;
  for (const one of open) if ((await about(one.goalId)) === mine) same = one;
  if (!same) return;
  const name = erasureName(same.number);
  const message =
    same.state === 'waiting'
      ? `This one is being erased already. See ${name} below.`
      : `${name} is about this one and did not finish. Press “Try again” there.`;
  throw new Fault('the-form-has-problems', message, { errors: [{ field, message }] });
}
async function start(
  tx: Tx,
  tenant: Workspace,
  { id }: Request,
  more: Parameters<ReturnType<Tx['update']>['set']>[0],
): Promise<void> {
  // It holds everything else of the workspace, so it does not give up at the first trouble
  const jobId = await enqueue(tx, tenant, { kind: ERASE, refs: { request: id }, mostTries: 5 });
  await tx
    .update(recordRequests)
    .set({ state: 'waiting', jobId, ...more })
    .where(eq(recordRequests.id, id));
}
async function here(tx: Tx, id: string, hold = false): Promise<Request> {
  const wanted = tx.select().from(recordRequests).where(eq(recordRequests.id, id));
  const [row] = await (hold ? wanted.for('update') : wanted);
  if (!row) throw new Fault('not-found', 'This request is no longer here. Start again.');
  return row;
}
async function shown(tx: Tx, row: Request): Promise<RequestPage> {
  const { question } = await goal(tx, row.goalId);
  const open = row.state === 'looking' || row.state === 'waiting';
  const work = open && row.jobId ? await job(tx, row.jobId) : undefined;
  return {
    ...{ id: row.id, kind: row.kind, state: row.state, goal: row.goalId, person: row.person, at: row.createdAt },
    working: open,
    name: row.number === null ? null : erasureName(row.number),
    question: question.name,
    noun: question.noun,
    record: row.recordId,
    found: row.found as Found | null,
    // One that did not finish knows some of them, for whoever tries again
    counts: row.state === 'done' ? (row.counts as Counts) : null,
    problem: row.problem,
    ended: row.endedAt,
    progress: work ? { percent: work.progress, doing: work.doing } : null,
  };
}

export { DAYS };
