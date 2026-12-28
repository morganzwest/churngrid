import type { Actor, CompanyAnswer } from '@churngrid/contract';
import { and, type Db, eq, gt, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import type { Outside } from '@churngrid/egress';
import { append } from '@churngrid/ledger';
import { enqueue, hurry, type Work } from '@churngrid/queue';
import type { Vault } from '@churngrid/vault';
import { CompaniesHouse, NoAnswer } from './companies-house.ts';
import { judge, next } from './judge.ts';
import { companyNumber } from './numbers.ts';

const { companyAnswers, jobs, outsideServices } = schema;
export type Workspace = Required<Tenant>;
export interface EnrichParts {
  db: Db;
  vault: Vault;
  outside: Outside;
}

export const LOOKUPS = 'companies';
/** Companies House allows 600 questions in five minutes. Some are left for whoever else uses the same key. */
const [MOST_ASKED, WINDOW] = [500, 300];
/** When nobody is there, one question goes out every quarter of an hour. */
const AWAY = 900;
/** Kept for 30 days (FR-57), and asked again a little before. */
const DAYS = 27;
/** One company can fail by itself. After so many in a row nobody is there. */
const FAILED = 3;
/** How many answers are lost if everything stops at the worst moment. */
const AT_A_TIME = 20;
/** As in the contract. */
const MOST = 100_000;

export async function service(tx: Tx, held = false) {
  const found = tx.select().from(outsideServices).where(eq(outsideServices.kind, 'companies'));
  const [row] = await (held ? found.for('no key update') : found);
  return row;
}
const change = (tx: Tx, set: Partial<typeof outsideServices.$inferInsert>) =>
  tx.update(outsideServices).set(set).where(eq(outsideServices.kind, 'companies'));

const waitingJob = and(eq(jobs.kind, LOOKUPS), eq(jobs.status, 'waiting'));
/** Asks about every company that has no answer yet. One that waits already does it too. */
export async function queueLookups(tx: Tx, tenant: Tenant, now = false): Promise<void> {
  if (!(await service(tx))) return;
  const [waiting] = await tx.select({ id: jobs.id }).from(jobs).where(waitingJob).limit(1);
  if (!waiting) await enqueue(tx, tenant, { kind: LOOKUPS });
  else if (now) await hurry(tx, waiting.id);
}

/** Every number of a list that is one, with how the table writes it. */
function numbersIn(written: Iterable<string>): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let count = 0;
  for (const text of new Set(written)) {
    const number = text.length <= 40 && companyNumber(text);
    if (!number) continue;
    found.set(number, [...(found.get(number) ?? []), text]);
    if (++count === MOST) break;
  }
  return found;
}
const current = gt(companyAnswers.askedAt, sql`now() - interval '30 days'`);

/** What is known about the companies in a list, for the engine. Undefined while nobody has switched it on. */
export async function companyFacts(tx: Tx, written: Iterable<string>): Promise<CompanyAnswer[] | undefined> {
  if (!(await service(tx))) return undefined;
  const numbers = numbersIn(written);
  const kept = await tx
    .select({ number: companyAnswers.number, answer: companyAnswers.answer })
    .from(companyAnswers)
    .where(current);
  return kept.flatMap(({ number, answer }) =>
    (numbers.get(number) ?? []).map((text) => ({ number: text.trim(), ...answer })),
  );
}
/** Changes whenever facts worked out with the answers could be others, but not with every one that comes. */
export async function companyMark(tx: Tx): Promise<string | null> {
  return (await service(tx))?.answeredAt?.toISOString() ?? null;
}

export interface LookupState {
  problem: 'refused' | 'away' | null;
  /** Whether there is something it is still working on, or waiting for. */
  asking: boolean;
  /** How many companies there are still to ask about. Only roughly, while it is at work. */
  left: number;
}
/** For a recipe that asks: how far it is, or that nobody has switched it on. */
export type Lookups = LookupState | 'off';
/** Null while nobody has switched it on. */
export async function lookupState(tx: Tx): Promise<LookupState | null> {
  const row = await service(tx);
  if (!row) return null;
  const open = await tx.$count(jobs, and(eq(jobs.kind, LOOKUPS), sql`${jobs.status} in ('waiting', 'running')`));
  return { problem: row.problem, asking: open > 0 && !row.problem, left: row.leftOver };
}

/**
 * Asks about the companies in `read` that have no answer yet, as many as may be asked at once. What is left waits for the
 * next time. Nothing but numbers leaves, one at a time.
 */
export async function lookUp(o: EnrichParts, work: Work, read: () => Promise<Iterable<string>>) {
  const { tenant } = work;
  const { orgId, workspaceId } = tenant;
  const now = await o.db.withTenant(tenant, (tx) => service(tx));
  if (!now || now.problem === 'refused') return {};
  if (now.restUntil && now.restUntil > new Date())
    return { save: (tx: Tx) => later(tx, tenant, now.restUntil ?? new Date()) };
  const numbers = numbersIn(await read());
  const due = await o.db.withTenant(tenant, async (tx) => {
    const fresh = await tx
      .select({ number: companyAnswers.number })
      .from(companyAnswers)
      .where(and(current, gt(companyAnswers.againAt, sql`now()`)));
    for (const { number } of fresh) numbers.delete(number);
    await change(tx, { leftOver: numbers.size, ...(numbers.size === 0 ? { problem: null } : {}) });
    return [...numbers.keys()];
  });
  if (due.length === 0) return {};

  const started = Date.now();
  let left = due.length;
  let any = false;
  let why: NoAnswer['why'] | undefined;
  let skipped = 0;
  let answers: (typeof companyAnswers.$inferInsert)[] = [];
  const keep = async () => {
    const kept = answers;
    answers = [];
    await o.db.withTenant(tenant, async (tx) => {
      // Switched off meanwhile: what came back is not wanted any more
      if (!(await service(tx, true))) throw new Off();
      if (kept.length > 0) {
        any = true;
        await tx
          .insert(companyAnswers)
          .values(kept)
          .onConflictDoUpdate({
            target: [companyAnswers.orgId, companyAnswers.workspaceId, companyAnswers.number],
            set: { answer: sql`excluded.answer`, askedAt: sql`now()`, againAt: sql`excluded.again_at` },
          });
      }
      await change(tx, { leftOver: left, problem: null });
    });
  };
  try {
    const key = await o.db.withTenant(tenant, async (tx) => {
      const row = await service(tx);
      if (!row) throw new Off();
      return o.vault.open(tx, tenant, 'connection.key', row.key);
    });
    const house = new CompaniesHouse(o.outside, { org: orgId, job: work.id, key });
    let inARow = 0;
    for (const number of due) {
      work.signal.throwIfAborted();
      // One company takes two questions
      if (house.asked + 2 > MOST_ASKED) break;
      const today = new Date().toISOString().slice(0, 10);
      const found = await house.company(number).catch((error) => {
        if (!(error instanceof NoAnswer)) throw error;
        if (error.why === 'unclear') return null;
        if (error.why !== 'away' || ++inARow === FAILED) throw error;
        return undefined;
      });
      if (found === undefined) {
        skipped += 1;
        continue;
      }
      inARow = 0;
      const answer = found ? judge(found.company, found.history, found.whole, today) : UNKNOWN;
      // The day after something is due there it can be late
      const { until } = answer;
      const usual = next(today, DAYS);
      const again = until && until > today && until < usual ? next(until) : usual;
      answers.push({ orgId, workspaceId, number, answer, againAt: new Date(again) });
      left -= 1;
      if (answers.length === AT_A_TIME) await keep();
    }
    await keep();
  } catch (error) {
    if (error instanceof Off) return {};
    if (!(error instanceof NoAnswer)) throw error;
    why = error.why;
    await keep().catch((e) => {
      if (!(e instanceof Off)) throw e;
    });
  }
  // Only those that failed by themselves are left: no hurry
  if (!why && skipped > 0 && left === skipped) why = 'away';
  const wait = why === 'away' ? AWAY : WINDOW;
  const restUntil = new Date((why ? Date.now() : started) + wait * 1000);
  return {
    save: async (tx: Tx) => {
      const row = await service(tx, true);
      // Somebody has switched it off, or given another key, while this was under way
      if (!row || row.key !== now.key) return;
      const problem = why === 'refused' || why === 'away' ? why : null;
      await change(tx, {
        problem,
        restUntil: left > 0 && why !== 'refused' ? restUntil : null,
        ...(any ? { answeredAt: new Date() } : {}),
      });
      if (problem === 'refused')
        await append(
          tx,
          { ...tenant, actor: ITSELF },
          { type: 'connection.changed', text: 'Companies House refused the key', ref: 'companies' },
        );
      else if (left > 0) await later(tx, tenant, restUntil);
    },
  };
}
class Off extends Error {}
const ITSELF = { kind: 'system', id: 'system', route: 'Schedule', address: null } as const satisfies Actor;
const UNKNOWN: Omit<CompanyAnswer, 'number'> = { created: null, closed: null, from: null, until: null, late: [] };

/** The next part of the work, at its time. */
async function later(tx: Tx, tenant: Workspace, at: Date): Promise<void> {
  const [waiting] = await tx.select({ id: jobs.id }).from(jobs).where(waitingJob).limit(1);
  const id = waiting?.id ?? (await enqueue(tx, tenant, { kind: LOOKUPS }));
  await tx
    .update(jobs)
    .set({ runAfter: at })
    .where(and(eq(jobs.id, id), eq(jobs.status, 'waiting')));
}

/** Asks again where an answer has become old, and forgets those that are older than 30 days. */
export async function lookupsDue(db: Db, signal: AbortSignal): Promise<void> {
  const due = await db.withoutTenant(async (tx) => {
    await tx.execute(sql`select churngrid.companies_tidy()`);
    return tx.execute<{ org_id: string; workspace_id: string }>(sql`select * from churngrid.companies_due(500)`);
  });
  for (const { org_id: orgId, workspace_id: workspaceId } of due) {
    if (signal.aborted) return;
    const tenant = { orgId, workspaceId, actor: ITSELF };
    await db.withTenant(tenant, (tx) => queueLookups(tx, tenant));
  }
}
