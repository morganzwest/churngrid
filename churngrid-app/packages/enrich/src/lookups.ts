import { randomInt } from 'node:crypto';
import type { Actor, CompanyAnswer } from '@churngrid/contract';
import { and, type Db, eq, gt, inArray, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import type { Outside } from '@churngrid/egress';
import { append } from '@churngrid/ledger';
import { enqueue, type Handler, hurry, type Work } from '@churngrid/queue';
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
/** How many seconds one job asks before it lets others have their turn. */
const MOST_TIME = 60;
/** When nobody is there, one question goes out every quarter of an hour. */
const AWAY = 900;
/** Kept for 30 days (FR-57), and asked again a little before. */
const DAYS = 27;
/** One company can fail by itself. After so many in a row it is seen whether anybody is there. */
const FAILED = 3;
/** Any number would do to see whether somebody answers, because a company that is not there is an answer too. */
export const ANY = '00000006';
/** How many answers are lost if everything stops at the worst moment. */
const AT_A_TIME = 20;
/** As in the contract. */
const MOST = 100_000;

export async function service(tx: Tx, held = false) {
  const found = tx.select().from(outsideServices).where(eq(outsideServices.kind, 'companies'));
  const [row] = await (held ? found.for('no key update') : found);
  return row;
}
const change = (
  tx: Tx,
  set: Partial<Omit<typeof outsideServices.$inferInsert, 'answeredAt'>> & { answeredAt?: ReturnType<typeof sql> },
) => tx.update(outsideServices).set(set).where(eq(outsideServices.kind, 'companies'));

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
  problem: 'refused' | 'away' | 'broken' | null;
  /** Whether any answer has ever come. */
  answered: boolean;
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
  return {
    problem: row.problem,
    answered: row.answeredAt !== null,
    asking: open > 0 && !row.problem,
    left: row.leftOver,
  };
}

/**
 * Asks about the companies in `read` that have no answer yet, as many as may be asked at once. What is left waits for the
 * next time. Nothing but numbers leaves, one at a time.
 */
export const lookups = (o: EnrichParts, read: (tenant: Workspace) => Promise<Iterable<string>>): Handler => ({
  run: (work) => lookUp(o, work, () => read(work.tenant)),
  // Something broke over here. It is tried again, and nobody waits for it meanwhile
  async stopped(tx, tenant, how) {
    const row = await service(tx, true);
    if (how !== 'failed' || !row || row.problem === 'refused') return;
    await change(tx, { problem: 'broken' });
    await later(tx, tenant, inSeconds(AWAY));
  },
});

async function lookUp(o: EnrichParts, work: Work, read: () => Promise<Iterable<string>>) {
  const { tenant } = work;
  const { orgId, workspaceId } = tenant;
  /** The key has gone or is another. Whoever changed it may have counted on this job. */
  const again = { save: (tx: Tx) => queueLookups(tx, tenant) };
  const now = await o.db.withTenant(tenant, (tx) => service(tx));
  if (!now || now.problem === 'refused') return {};
  const numbers = numbersIn(await read());
  const due = await o.db.withTenant(tenant, async (tx) => {
    const row = await service(tx, true);
    if (row?.key !== now.key) return null;
    // Kept by a job that stopped before it could say so
    const newest = sql`(select max(${companyAnswers.askedAt}) from ${companyAnswers})`;
    await tx
      .update(outsideServices)
      .set({ answeredAt: newest })
      .where(
        and(
          eq(outsideServices.kind, 'companies'),
          sql`${newest} > coalesce(${outsideServices.answeredAt}, '-infinity')`,
        ),
      );
    const known = await tx
      .select({ number: companyAnswers.number, fresh: sql<boolean>`${current} and ${companyAnswers.againAt} > now()` })
      .from(companyAnswers);
    // Nobody looks at these any more
    const gone = known.filter((k) => !k.fresh && !numbers.has(k.number)).map((k) => k.number);
    if (gone.length > 0) await tx.delete(companyAnswers).where(inArray(companyAnswers.number, gone.slice(0, 10_000)));
    for (const { number, fresh } of known) if (fresh) numbers.delete(number);
    if (numbers.size === 0) {
      await change(tx, { leftOver: 0, problem: null });
      return [];
    }
    // Not yet. Another job may have begun too, and two at once would ask everything twice
    const [rest] = await tx
      .select({ until: outsideServices.restUntil })
      .from(outsideServices)
      // By the clock that also starts the jobs, or one could wake up too early again and again
      .where(and(eq(outsideServices.kind, 'companies'), gt(outsideServices.restUntil, sql`now()`)));
    if (rest?.until) return rest.until;
    await change(tx, { leftOver: numbers.size, restUntil: inSeconds(WINDOW) });
    return shuffled([...numbers.keys()]);
  });
  if (!due) return again;
  if (due instanceof Date) return { save: (tx: Tx) => later(tx, tenant, due) };
  if (due.length === 0) return {};

  const started = Date.now();
  let left = due.length;
  let any = false;
  let why: NoAnswer['why'] | undefined;
  let skipped = 0;
  let answers: (typeof companyAnswers.$inferInsert)[] = [];
  /** Only while it is switched on with the same key. */
  const still = async (tx: Tx, held = false) => {
    if ((await service(tx, held))?.key !== now.key) throw new Off();
  };
  const keep = async () => {
    const kept = answers;
    answers = [];
    await o.db.withTenant(tenant, async (tx) => {
      await still(tx, true);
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
  const say = (number: string, answer: Omit<CompanyAnswer, 'number'>, again: string) => {
    answers.push({ orgId, workspaceId, number, answer, againAt: new Date(again) });
    left -= 1;
  };
  let house: CompaniesHouse | undefined;
  try {
    const key = await o.db.withTenant(tenant, async (tx) => {
      await still(tx);
      return o.vault.open(tx, tenant, 'connection.key', now.key);
    });
    house = new CompaniesHouse(o.outside, { org: orgId, job: work.id, key });
    const today = new Date().toISOString().slice(0, 10);
    let inARow = 0;
    /** Not understood. One is about that company, and several in a row are about the service. */
    let unclear: string[] = [];
    const settle = () => {
      for (const number of unclear) say(number, UNKNOWN, next(today));
      unclear = [];
    };
    for (const number of due) {
      work.signal.throwIfAborted();
      // One company takes two questions
      if (house.asked + 2 > MOST_ASKED || Date.now() - started > MOST_TIME * 1000) break;
      await o.db.withTenant(tenant, (tx) => still(tx));
      let found: Awaited<ReturnType<CompaniesHouse['company']>>;
      try {
        found = await house.company(number);
      } catch (error) {
        if (!(error instanceof NoAnswer) || error.why === 'refused' || error.why === 'busy') throw error;
        if (error.why === 'unclear') unclear.push(number);
        else skipped += 1;
        if (++inARow < FAILED) continue;
        // Either nobody is there, or these few happened to come together. One that is always there tells
        await house.company(ANY);
        inARow = 0;
        settle();
        continue;
      }
      inARow = 0;
      settle();
      const answer = found ? judge(found.company, found.history, found.whole, today) : UNKNOWN;
      // The day after something is due there it can be late
      const { until } = answer;
      const usual = next(today, DAYS);
      say(number, answer, until && until >= today && until < usual ? next(until) : usual);
      if (answers.length >= AT_A_TIME) await keep();
    }
    settle();
    await keep();
  } catch (error) {
    if (error instanceof Off) return again;
    if (!(error instanceof NoAnswer)) {
      // The next try finds that it has to rest, and so never says that this one broke
      if (!work.signal.aborted)
        await o.db.withTenant(tenant, async (tx) => {
          if ((await service(tx, true))?.key === now.key) await change(tx, { problem: 'broken' });
        });
      throw error;
    }
    // Not even the one that is always there can be read
    why = error.why === 'unclear' ? 'away' : error.why;
    await keep().catch((e) => {
      if (!(e instanceof Off)) throw e;
    });
  }
  // Only those that failed by themselves are left: no hurry
  if (!why && skipped > 0 && left === skipped) why = 'away';
  // As long as so many questions may take, so that no window ever holds more than are allowed
  const pause = started + ((house?.asked ?? 0) / MOST_ASKED) * WINDOW * 1000;
  const restUntil = why === 'away' ? inSeconds(AWAY) : why === 'busy' ? inSeconds(WINDOW) : new Date(pause);
  return {
    save: async (tx: Tx) => {
      const row = await service(tx, true);
      // Somebody has switched it off, or given another key, while this was under way
      if (row?.key !== now.key) return queueLookups(tx, tenant);
      const problem = why === 'refused' || why === 'away' ? why : null;
      await change(tx, {
        problem,
        restUntil: why === 'refused' ? null : restUntil,
        ...(any ? { answeredAt: sql`now()` } : {}),
      });
      if (problem === 'refused')
        await append(
          tx,
          { ...tenant, actor: ITSELF },
          { type: 'connection.changed', text: 'Companies House refused the key', ref: 'companies' },
        );
      else if (left > 0) await later(tx, tenant, restUntil);
      // One that came meanwhile waits for the whole window. It may have nothing left to do, and rests if it has
      else await tx.update(jobs).set({ runAfter: new Date() }).where(waitingJob);
    },
  };
}
const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000);
/** If the first ones can never be answered, the others still get their turn. */
function shuffled<T>(all: T[]): T[] {
  for (let i = all.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [all[i], all[j]] = [all[j] as T, all[i] as T];
  }
  return all;
}
/** Switched off, or given another key, while it was asking. What came back is not wanted any more. */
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
