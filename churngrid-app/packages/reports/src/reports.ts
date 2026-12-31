import { Fault, monthName, ReportData, type ReportSettings, reportName } from '@churngrid/contract';
import { and, type Db, desc, eq, schema, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { cancel } from '@churngrid/queue';
import { dayOf } from '@churngrid/recipes';
import { type Goal, goal } from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';
import type { Store } from '@churngrid/storage';
import { ready } from '@churngrid/watching';
import { dueMonth, monthsFrom, monthsWith, nextDay } from './months.ts';
import { ask, clear, fingerprintOf, jobsOf, open, Refs, runsOf } from './work.ts';

const { jobs, reportPeople, reports, reportSettings } = schema;
/** The page has the newest ones. Eight years are about a hundred. */
const LISTED = 200;
const NO_DAYS =
  'A report needs a live version that learned on which day it happened. Choose a date column in the data map, train again, and put the new version live.';

export interface ReportRow {
  id: string;
  number: number;
  month: string;
  version: number;
  fingerprint: string;
  person: string;
  at: Date;
  changed: Date | null;
}
export interface ReportsPage {
  goal: Goal;
  /** One is being made. */
  working: { month: string; percent: number; doing: string | null; stopping: boolean } | null;
  /** Why the last one was not made. */
  problem: { month: string; why: string } | null;
  live: number | null;
  /** The question knows on which day each record left. */
  dated: boolean;
  /** Months with a run near their end, the newest first. */
  months: string[];
  settings: ReportSettings;
  /** The next one that is made by the clock, and on which day. It waits when it is due and the data is not copied yet. */
  next: { month: string; day: string; waits: boolean } | null;
  people: { id: string; name: string; email: string; told: boolean }[];
  reports: ReportRow[];
}
interface Person {
  id: string;
  name: string;
  email: string;
  active: boolean;
}

/** The monthly report (FR-160, FR-161). */
export class Reports {
  readonly #o: { db: Db; store: Store; people: (tenant: Tenant) => Promise<Person[]> };
  constructor(o: { db: Db; store: Store; people: (tenant: Tenant) => Promise<Person[]> }) {
    this.#o = o;
  }

  async page(tenant: Workspace, goalId: string): Promise<ReportsPage> {
    const people = await this.#o.people(tenant);
    return this.#o.db.withTenant(
      tenant,
      async (tx) => {
        const asked = await goal(tx, goalId);
        const now = await ready(tx, asked.id);
        const [settings] = await tx.select().from(reportSettings).where(eq(reportSettings.goalId, asked.id));
        const told = new Set(
          (await tx.select().from(reportPeople).where(eq(reportPeople.goalId, asked.id))).map((p) => p.userId),
        );
        const rows = await tx
          .select()
          .from(reports)
          .where(eq(reports.goalId, asked.id))
          .orderBy(desc(reports.number))
          .limit(LISTED);
        const [last] = await tx
          .select()
          .from(jobs)
          .where(jobsOf(asked.id))
          .orderBy(desc(jobs.createdAt), desc(jobs.id))
          .limit(1);
        const { month = '' } = (last?.refs ?? {}) as { month?: string };
        const today = dayOf(new Date());
        const next = settings?.done ? { month: monthsFrom(settings.done, 1), day: nextDay(settings.done) } : null;
        return {
          goal: asked,
          working:
            last?.status === 'waiting' || last?.status === 'running'
              ? { month, percent: last.progress, doing: last.doing, stopping: last.cancelAsked }
              : null,
          problem: last?.status === 'failed' ? { month, why: last.problem ?? 'The work could not be done.' } : null,
          live: now?.version.number ?? null,
          dated: now?.dated ?? true,
          months: monthsWith(await runsOf(tx, asked.id), today),
          settings: { auto: Boolean(settings?.done), names: settings?.names ?? true },
          next: next && { ...next, waits: next.month <= dueMonth(new Date()) },
          people: people
            .filter((p) => p.active)
            .map(({ id, name, email }) => ({ id, name, email, told: told.has(id) })),
          reports: rows.map(shown),
        };
      },
      { oneMoment: true },
    );
  }

  async make(tenant: Workspace, form: { goal: string; month: string }): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      // Two that ask at the same moment wait for each other here
      await held(tx, tenant, id);
      const now = await ready(tx, id);
      if (!now?.dated) throw new Fault('not-allowed', NO_DAYS);
      const months = monthsWith(await runsOf(tx, id), dayOf(new Date()));
      if (!months.includes(form.month))
        throw new Fault('not-allowed', 'Nobody was scored near the end of this month. Choose another one.');
      if (await tx.$count(jobs, and(jobsOf(id), open)))
        throw new Fault('not-allowed', 'A report is being made already. Wait until it is done.');
      await ask(tx, tenant, id, form.month);
      await append(tx, tenant, {
        ...{ type: 'report.made', text: `Asked for the ${monthName(form.month)} report`, goal: id },
      });
    });
  }

  async stop(tenant: Workspace, form: { goal: string }): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const { id: goalId } = await goal(tx, form.goal);
      const mine = and(jobsOf(goalId), open);
      const [found] = await tx.select().from(jobs).where(mine);
      if (found?.cancelAsked) return;
      // The trail before the job, in the same order as whoever saves a report
      await append(tx, tenant, { type: 'report.made', text: 'Making a monthly report was stopped', goal: goalId });
      const [now] = await tx.select().from(jobs).where(mine).for('update');
      if (!now) throw new Fault('not-allowed', 'No report is being made now.');
      await cancel(tx, now.id);
      // Nobody is at work on one that waits, so nobody else would clear what an earlier try has left
      if (now.status === 'waiting') await clear(this.#o, tenant, Refs.parse(now.refs).report);
    });
  }

  async set(
    tenant: Workspace,
    { goal: goalId, ...change }: { goal: string; auto?: boolean | undefined; names?: boolean | undefined },
  ): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, goalId);
      const before = await held(tx, tenant, id);
      const { auto = before.auto, names = before.names } = change;
      if (auto && !before.auto && !(await ready(tx, id))?.dated) throw new Fault('not-allowed', NO_DAYS);
      if (auto === before.auto && names === before.names) return;
      await tx
        .update(reportSettings)
        // The next one is about a month that is not over yet, or whose 2nd has not come
        .set({ names, ...(auto === before.auto ? {} : { done: auto ? dueMonth(new Date()) : null }) })
        .where(eq(reportSettings.goalId, id));
      const said = [
        auto !== before.auto && (auto ? 'made on the 2nd of each month' : 'no longer made by itself'),
        names !== before.names && (names ? 'shows names' : 'shows IDs instead of names'),
      ].filter(Boolean);
      await append(tx, tenant, {
        ...{ type: 'report.changed', text: `Monthly report ${said.join(', ')}`, goal: id },
        detail: { before: { ...before }, after: { auto, names } },
      });
    });
  }

  /** Whether somebody is told when one is ready. */
  async tell(tenant: Workspace, form: { goal: string; person: string; told: boolean }): Promise<void> {
    const { orgId, workspaceId } = tenant;
    const person = (await this.#o.people(tenant)).find((p) => p.id === form.person && p.active);
    if (form.told && !person) throw new Fault('not-found', 'This person is not active in your organisation any more.');
    await this.#o.db.withTenant(tenant, async (tx) => {
      const { id: goalId } = await goal(tx, form.goal);
      const row = { orgId, workspaceId, goalId, userId: form.person };
      const { count } = form.told
        ? await tx.insert(reportPeople).values(row).onConflictDoNothing()
        : await tx
            .delete(reportPeople)
            .where(and(eq(reportPeople.goalId, goalId), eq(reportPeople.userId, form.person)));
      if (count === 0) return;
      await append(tx, tenant, {
        type: 'report.changed',
        text: `Chose who is ${form.told ? '' : 'no longer '}told when a monthly report is ready`,
        ...{ goal: goalId, ref: form.person },
      });
    });
  }

  async report(tenant: Workspace, id: string): Promise<ReportRow & { data: ReportData }> {
    const row = await this.#o.db.withTenant(tenant, (tx) => one(tx, id));
    const file = await this.#o.store.readAll(tenant, { kind: 'report', report: id, file: 'report.json' });
    // It is what says that nobody changed it
    if (fingerprintOf(file) !== row.fingerprint)
      throw new Fault('not-allowed', 'This report does not match its fingerprint, so it is not shown. Make it again.');
    return { ...shown(row), data: ReportData.parse(JSON.parse(file.toString())) };
  }

  /** The PDF. Written down, because it leaves ChurnGrid. */
  async download(tenant: Workspace, id: string): Promise<Buffer> {
    const { number, goalId, month } = await this.#o.db.withTenant(tenant, (tx) => one(tx, id));
    await this.report(tenant, id);
    const file = await this.#o.store.readAll(tenant, { kind: 'report', report: id, file: 'report.pdf' });
    await this.#o.db.withTenant(tenant, (tx) =>
      append(tx, tenant, {
        type: 'report.downloaded',
        text: `${reportName(number)}: ${monthName(month)} report downloaded as a PDF`,
        ...{ goal: goalId, ref: id },
      }),
    );
    return file;
  }
}

const shown = ({ id, number, month, version, fingerprint, person, madeAt, changedAt }: typeof reports.$inferSelect) => {
  return { id, number, month, version, fingerprint, person, at: madeAt, changed: changedAt };
};
async function one(tx: Tx, id: string) {
  const [row] = await tx.select().from(reports).where(eq(reports.id, id));
  if (!row) throw new Fault('not-found', 'There is no such report here.');
  return row;
}
/** The settings, held until this ends. */
async function held(tx: Tx, { orgId, workspaceId }: Workspace, goalId: string): Promise<ReportSettings> {
  await tx.insert(reportSettings).values({ orgId, workspaceId, goalId }).onConflictDoNothing();
  const [row] = await tx.select().from(reportSettings).where(eq(reportSettings.goalId, goalId)).for('update');
  if (!row) throw new Error('No settings of a report');
  return { auto: row.done !== null, names: row.names };
}
