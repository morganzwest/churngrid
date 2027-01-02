import { erasureName, Fault, KEEP_LIMITS, newId } from '@churngrid/contract';
import { and, desc, eq, inArray, isNotNull, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { newest, tableNames } from '@churngrid/maps';
import { cancel, enqueue, job } from '@churngrid/queue';
import type { WithEngine } from '@churngrid/recipes';
import { goal, goals, live, savedMeanwhile } from '@churngrid/settings';
import { letIn, nearlyErased, newInTables, readManifest, type Workspace } from '@churngrid/sources';
import { rulesOf } from './clear.ts';
import { type Counts, ERASE, LOOK, type Request } from './erase.ts';
import type { Found } from './find.ts';
import type { Rules } from './kept.ts';
import { type Answer, answered, type Said, shownOf, undecided } from './said.ts';

const { jobs, modelVersions, privacyRules, recordRequests, settingVersions } = schema;
const DAY = 86_400_000;
const KEPT = Object.keys(KEEP_LIMITS) as (keyof Rules)[];
const same = (a: Rules, b: Rules) => KEPT.every((field) => a[field] === b[field]);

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
  /** The ways to write its ID that are still somewhere, and which of them somebody said are the same (FR-175). */
  alike: Said[];
  /** How many of them there are, because not all are shown. */
  ways: { same: number; other: number; open: number };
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
  /** Tables that keep out IDs that are like an erased one, and how many rows of the newest copy that was (FR-176). */
  out: { table: string; name: string; rows: number }[];
  /** Versions that learned from an erased record, and by when each has to be replaced (FR-154). */
  versions: { goal: string; question: string; number: number; stage: string; by: Date }[];
}

export interface SentPage {
  records: number;
  /** The first of them, so that nobody discards somebody real by mistake. */
  first: string[];
  /** When they were counted. */
  at: string;
  working: boolean;
  doing: string | null;
  /** The last try did not finish. */
  failed: boolean;
}

/** Retention, a copy of everything about one record, and erasing it (15.1 in the plan). */
export class Privacy {
  readonly #o: Pick<WithEngine, 'db' | 'store' | 'vault'>;
  constructor(o: Pick<WithEngine, 'db' | 'store' | 'vault'>) {
    this.#o = o;
  }

  async page(tenant: Workspace): Promise<PrivacyPage> {
    const out = await this.#out(tenant);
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
        out,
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

  async #out(tenant: Workspace): Promise<PrivacyPage['out']> {
    const { names, copied } = await this.#o.db.withTenant(tenant, async (tx) => {
      const near = await nearlyErased(tx);
      return { names: await tableNames(tx), copied: (await newest(tx)).filter((t) => near.has(t.table.id)) };
    });
    return Promise.all(
      copied.map(async ({ table: { id }, kept }) => ({
        ...{ table: id, name: names.get(id) ?? '' },
        rows: (await readManifest(this.#o.store, tenant, id, kept.at)).alike,
      })),
    );
  }

  /** `seen` are the times that the person changed. */
  async keepFor(tenant: Workspace, { seen, ...form }: Rules & { seen: Rules }): Promise<void> {
    const errors = KEPT.flatMap((field) => {
      const [least, most] = KEEP_LIMITS[field];
      const unit = field === 'singleDays' ? 'days' : 'months';
      return Number.isInteger(form[field]) && form[field] >= least && form[field] <= most
        ? []
        : [{ field, message: `Enter a whole number of ${unit} from ${least} to ${most.toLocaleString('en-GB')}.` }];
    });
    if (errors.length > 0) throw new Fault('the-form-has-problems', 'Some of this needs changing.', { errors });
    await this.#o.db.withTenant(tenant, async (tx) => {
      const { orgId, workspaceId } = tenant;
      // Two people at the same moment take turns. Before the first change there is no row that could be held instead
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`keep ${workspaceId}`}, 0))`);
      const before = await rulesOf(tx);
      if (!same(before, seen)) throw savedMeanwhile();
      const { singleDays, runMonths, copyMonths, trailMonths } = form;
      const after: Rules = { singleDays, runMonths, copyMonths, trailMonths };
      if (same(before, after)) return;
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

  /** Somebody said whose every ID is that is like the one they asked for. Only then it is looked for everywhere (FR-175). */
  async choose(tenant: Workspace, { id, ...now }: { id: string } & Answer): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const row = await here(tx, id, true);
      if (row.state !== 'choosing')
        throw new Fault('not-allowed', 'This was answered already. Read what comes next before you go on.');
      const { said, missing } = answered(alikeOf(row), row.recordId, now);
      if (missing.length > 0)
        throw new Fault('the-form-has-problems', 'Say for each ID whose it is.', {
          errors: missing.map((s) => ({ field: s.id, message: 'Say whose this ID is.' })),
        });
      const save = (more: { state?: 'looking'; jobId?: string }) =>
        tx
          .update(recordRequests)
          .set({ alike: said, ...more })
          .where(eq(recordRequests.id, row.id));
      const left = undecided(said).length;
      // The next ones are shown when there are more
      await save(
        left > 0
          ? {}
          : { state: 'looking', jobId: await enqueue(tx, tenant, { kind: LOOK, refs: { request: row.id } }) },
      );
      const [same, other] = [true, false].map((is) => said.filter((s) => s.same === is).length);
      await append(tx, tenant, {
        type: 'record.viewed',
        text: `Somebody said which IDs mean one record: ${same} ${same === 1 ? 'does' : 'do'}, ${other} ${other === 1 ? 'does' : 'do'} not${left > 0 ? `, and ${left} ${left === 1 ? 'is' : 'are'} still open` : ''}`,
        goal: row.goalId,
        ref: row.recordId,
      });
    });
  }
  /** Somebody said that whoever has this ID is not the erased one that it is like (FR-176). */
  async letIn(tenant: Workspace, form: { table: string; id: string }): Promise<void> {
    const id = form.id.trim();
    const wrong = (message: string) =>
      new Fault('the-form-has-problems', 'Some of this needs changing.', { errors: [{ field: 'id', message }] });
    if (id === '' || id.length > 200) throw wrong('Write the ID as your data has it.');
    await this.#o.db.withTenant(tenant, async (tx) => {
      const name = (await tableNames(tx)).get(form.table);
      if (name === undefined) throw new Fault('not-found', 'This table is no longer here. Load the page again.');
      const not = await letIn(tx, this.#o.vault, tenant, { table: form.table, id });
      if (not === 'erased') throw wrong('This very ID was erased, so it stays out for good.');
      if (not) throw wrong(`Nothing keeps this ID out of ${name}.`);
      await append(tx, tenant, { type: 'privacy.let_in', text: `An ID like an erased one was let in to ${name}` });
    });
  }

  /** How many records of a table only another system has sent, and whether they are being discarded (FR-184). */
  async sent(tenant: Workspace, table: string): Promise<SentPage> {
    const { now, last, at } = await this.#o.db.withTenant(tenant, async (tx) => {
      const [{ at } = { at: '' }] = await tx.execute<{ at: string }>(
        sql`select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
      );
      return {
        now: (await newest(tx)).find((t) => t.table.id === table)?.kept.at,
        last: await lastDiscard(tx, table),
        at,
      };
    });
    const working = isOpen(last);
    // A page that waits asks again and again, and there is a whole copy to read
    const { stays } =
      now && !working
        ? await newInTables(this.#o, tenant, [{ id: table, now, before: undefined }], AbortSignal.timeout(30_000))
        : { stays: [] };
    return {
      ...{ records: stays.length, first: stays.slice(0, 20).map((s) => s.record), at },
      ...{ working, doing: (working && last?.doing) || null, failed: last?.status === 'failed' && stays.length > 0 },
    };
  }
  /** Somebody read how many there were `at` a moment, and said that all of them go. */
  async discard(tenant: Workspace, { table, at }: { table: string; at: string }): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      // Two at once wait for each other here
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`discard ${table}`}, 0))`);
      if (isOpen(await lastDiscard(tx, table)))
        throw new Fault('not-allowed', 'They are being discarded already. Load the page again.');
      const name = (await tableNames(tx)).get(table);
      if (name === undefined) throw new Fault('not-found', 'This table is no longer here. Load the page again.');
      await enqueue(tx, tenant, { kind: ERASE, refs: { table, until: at }, mostTries: 5 });
      await append(tx, tenant, {
        type: 'privacy.discarded',
        text: `Somebody asked to discard what only another system has sent about ${name}`,
        ref: table,
      });
    });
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

const lastDiscard = async (tx: Tx, table: string) => {
  const [last] = await tx
    .select({ status: jobs.status, doing: jobs.doing })
    .from(jobs)
    .where(and(eq(jobs.kind, ERASE), sql`${jobs.refs} ->> 'table' = ${table}`))
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(1);
  return last;
};
const isOpen = (last: { status: string } | undefined) => last?.status === 'waiting' || last?.status === 'running';

/** One from before a person was asked has none. */
const alikeOf = (row: Request) => (row.alike ?? []) as Said[];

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
    ...shownOf(row.recordId, alikeOf(row)),
    found: row.found as Found | null,
    // One that did not finish knows some of them, for whoever tries again
    counts: row.state === 'done' ? (row.counts as Counts) : null,
    problem: row.problem,
    ended: row.endedAt,
    progress: work ? { percent: work.progress, doing: work.doing } : null,
  };
}
