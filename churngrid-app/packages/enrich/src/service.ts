import type { Actor } from '@churngrid/contract';
import { and, type Db, eq, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import type { Outside } from '@churngrid/egress';
import { enqueue, type Handler, hurry } from '@churngrid/queue';
import type { Vault } from '@churngrid/vault';

const { jobs, outsideServices } = schema;
export type Workspace = Required<Tenant>;
export interface EnrichParts {
  db: Db;
  vault: Vault;
  outside: Outside;
}

/** The job that asks each service. */
export const [LOOKUPS, NOTES] = ['companies', 'notes'];
const JOBS = { companies: LOOKUPS, jev: NOTES };
export type Kind = keyof typeof JOBS;
/** What follows once new answers are there, in the same transaction. */
export type Next = (tx: Tx, tenant: Workspace) => Promise<void>;
/** When nobody is there, one question goes out every quarter of an hour. */
export const AWAY = 900;

export async function service(tx: Tx, kind: Kind, held = false) {
  const found = tx.select().from(outsideServices).where(eq(outsideServices.kind, kind));
  const [row] = await (held ? found.for('no key update') : found);
  return row;
}
type Now = ReturnType<typeof sql>;
export const change = (
  tx: Tx,
  kind: Kind,
  set: Partial<Omit<typeof outsideServices.$inferInsert, 'answeredAt'>> & { answeredAt?: Now },
) => tx.update(outsideServices).set(set).where(eq(outsideServices.kind, kind));

const waiting = (kind: Kind) => and(eq(jobs.kind, JOBS[kind]), eq(jobs.status, 'waiting'));
/** Asks about everything that has no answer yet. A job that waits already does it too. */
export async function queueWork(tx: Tx, tenant: Tenant, kind: Kind, now = false): Promise<void> {
  if (!(await service(tx, kind))) return;
  const [found] = await tx.select({ id: jobs.id }).from(jobs).where(waiting(kind)).limit(1);
  if (!found) await enqueue(tx, tenant, { kind: JOBS[kind] });
  else if (now) await hurry(tx, found.id);
}
/** The next part of the work, at its time. */
export async function later(tx: Tx, tenant: Workspace, kind: Kind, at: Date): Promise<void> {
  const [found] = await tx.select({ id: jobs.id }).from(jobs).where(waiting(kind)).limit(1);
  const id = found?.id ?? (await enqueue(tx, tenant, { kind: JOBS[kind] }));
  await tx
    .update(jobs)
    .set({ runAfter: at })
    .where(and(eq(jobs.id, id), eq(jobs.status, 'waiting')));
}
/** One that waits need not wait any longer. */
export const wake = (tx: Tx, kind: Kind) => tx.update(jobs).set({ runAfter: new Date() }).where(waiting(kind));

/** Until when it has to rest, by the clock that also starts the jobs, or one could wake up too early again and again. */
export async function resting(tx: Tx, kind: Kind): Promise<Date | null> {
  const [row] = await tx
    .select({ until: outsideServices.restUntil })
    .from(outsideServices)
    .where(and(eq(outsideServices.kind, kind), sql`${outsideServices.restUntil} > now()`));
  return row?.until ?? null;
}

export interface LookupState {
  problem: 'refused' | 'away' | 'broken' | 'limit' | null;
  /** Whether any answer has ever come. */
  answered: boolean;
  /** Whether there is something it is still working on, or waiting for. */
  asking: boolean;
  /** How many there are still to ask about. Only roughly, while it is at work. */
  left: number;
}
/** For a recipe that asks: how far it is, or that nobody has switched it on. */
export type Lookups = LookupState | 'off';
/** Null while nobody has switched it on. */
export async function lookupState(tx: Tx, kind: Kind): Promise<LookupState | null> {
  const row = await service(tx, kind);
  if (!row) return null;
  const open = await tx.$count(jobs, and(eq(jobs.kind, JOBS[kind]), sql`${jobs.status} in ('waiting', 'running')`));
  return {
    problem: row.problem,
    answered: row.answeredAt !== null,
    asking: open > 0 && !row.problem,
    left: row.leftOver,
  };
}
/** Answers may be there that a job kept before it stopped, or that were kept from before. */
export const caughtUp = (tx: Tx, kind: Kind, newest: Now) =>
  tx
    .update(outsideServices)
    .set({ answeredAt: newest })
    .where(and(eq(outsideServices.kind, kind), sql`${newest} > coalesce(${outsideServices.answeredAt}, '-infinity')`));
/** Says once that there are new answers. A job may have stopped between keeping them and saying so. */
export async function announce(tx: Tx, tenant: Workspace, kind: Kind, after: Next): Promise<void> {
  const { answeredAt, toldAt } = outsideServices;
  const [told] = await tx
    .update(outsideServices)
    .set({ toldAt: sql`${answeredAt}` })
    .where(and(eq(outsideServices.kind, kind), sql`${answeredAt} > coalesce(${toldAt}, '-infinity')`))
    .returning({ kind: outsideServices.kind });
  if (told) await after(tx, tenant);
}
/** Changes whenever facts worked out with the answers could be others, but not with every one that comes. */
export async function answersOf(tx: Tx, kind: Kind): Promise<string | null> {
  return (await service(tx, kind))?.answeredAt?.toISOString() ?? null;
}

/** Something broke over here. It is tried again, and nobody waits for it meanwhile. */
export const broke =
  (kind: Kind): NonNullable<Handler['stopped']> =>
  async (tx, tenant, how) => {
    const row = await service(tx, kind, true);
    if (how !== 'failed' || !row || row.problem === 'refused') return;
    await change(tx, kind, { problem: 'broken' });
    await later(tx, tenant, kind, inSeconds(AWAY));
  };

/** Why there is no answer. The words of the other side go nowhere. */
export class NoAnswer extends Error {
  override readonly name = 'NoAnswer';
  /** `unclear` is about one question only, and asking it again at once would not help. */
  readonly why: 'refused' | 'busy' | 'away' | 'unclear';
  /** It may have arrived all the same. */
  readonly sent: boolean;
  /** How many seconds the other side wants to be left alone. */
  readonly wait: number | undefined;
  constructor(why: NoAnswer['why'], { sent = false, wait }: { sent?: boolean; wait?: number | undefined } = {}) {
    super(`No answer: ${why}`);
    this.why = why;
    this.sent = sent;
    this.wait = wait;
  }
}
/** Switched off, or given another key, while it was asking. What came back is not wanted any more. */
export class Off extends Error {}
export const ITSELF = { kind: 'system', id: 'system', route: 'Schedule', address: null } as const satisfies Actor;
export const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000);
