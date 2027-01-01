import { randomUUID } from 'node:crypto';
import { type Actor, newId } from '@churngrid/contract';
import { and, type Db, eq, schema, sql, type Tenant, type Tx } from '@churngrid/db';

const { jobs, schedules } = schema;
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Refs = Record<string, Json>;

/** Thrown for something that trying again will not fix. The message is shown to the person who asked. */
export class CannotDo extends Error {
  override readonly name = 'CannotDo';
}
/** Thrown when there is no room for the work yet. It waits a little, and this does not count as a try. */
export class NotYet extends Error {
  override readonly name = 'NotYet';
}
/**
 * Thrown for something outside that may be right again in a while, such as a server that is down. It is tried again
 * after a minute, then four, then sixteen. Whatever `stopped` should say about it is written down before.
 */
export class TryAgain extends Error {
  override readonly name = 'TryAgain';
}
/** The person asked for the work to stop, or another worker has taken it over. */
class Stopped extends Error {}

/** Adds work in the same transaction as whatever it follows from. The same `requestKey` gives the same job. */
export async function enqueue(
  tx: Tx,
  tenant: Tenant,
  job: { kind: string; refs?: Refs; requestKey?: string; mostTries?: number },
): Promise<string> {
  if (tenant.workspaceId === undefined) throw new Error('A job belongs to a workspace');
  const [added] = await tx
    .insert(jobs)
    .values({
      id: newId('job'),
      orgId: tenant.orgId,
      workspaceId: tenant.workspaceId,
      kind: job.kind,
      refs: job.refs ?? {},
      requestKey: job.requestKey ?? null,
      actor: tenant.actor,
      ...(job.mostTries === undefined ? {} : { mostTries: job.mostTries }),
    })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  if (added) return added.id;
  const [known] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.kind, job.kind), eq(jobs.requestKey, job.requestKey ?? '')));
  if (!known) throw new Error('The job was not added');
  return known.id;
}

/** A job that waits for its next try does not wait any longer. False if it is not waiting. */
export async function hurry(tx: Tx, id: string): Promise<boolean> {
  const changed = await tx
    .update(jobs)
    .set({ runAfter: sql`now()` })
    .where(and(eq(jobs.id, id), eq(jobs.status, 'waiting')))
    .returning({ id: jobs.id });
  return changed.length > 0;
}

/** Stops a job that waits at once, and asks one that runs. False if it had already ended. */
export async function cancel(tx: Tx, id: string): Promise<boolean> {
  const changed = await tx.execute(sql`update ${jobs} set cancel_asked = true,
      status = case when status = 'waiting' then 'cancelled' else status end,
      finished_at = case when status = 'waiting' then now() end
    where id = ${id} and status in ('waiting', 'running') returning id`);
  return changed.length > 0;
}

export async function job(tx: Tx, id: string) {
  const [row] = await tx.select().from(jobs).where(eq(jobs.id, id));
  return row;
}

export interface Work {
  readonly id: string;
  readonly tenant: Required<Tenant>;
  readonly refs: Refs;
  /** Ends when the job is cancelled, the worker stops or the lease is lost. Pass it on to everything slow. */
  readonly signal: AbortSignal;
  /**
   * Does one part of the work once. If the job is picked up again later, the saved answer is used and the part is
   * not repeated. `save` runs in the same transaction that marks the part as done.
   */
  stage<T extends Json>(name: string, run: () => Promise<T>, save?: (tx: Tx, value: T) => Promise<void>): Promise<T>;
  /** `doing` is what it is busy with, in words, for whoever waits. */
  progress(percent: number, doing?: string): void;
}
export interface Handler {
  /** `save` runs in the same transaction that marks the job as done, so either both happen or neither does. */
  run(work: Work): Promise<{ result?: Json; save?: (tx: Tx) => Promise<void> }>;
  /** For the audit entry when it does not end well. In the same transaction as the ending. */
  stopped?(
    tx: Tx,
    tenant: Required<Tenant>,
    how: 'failed' | 'cancelled',
    problem: string | null,
    refs: Refs,
  ): Promise<void>;
}
export interface Schedule {
  everySeconds: number;
  run(signal: AbortSignal): Promise<void>;
}

/** What the worker writes down. IDs and kinds only, never what a job worked on (SEC-4). */
export interface WorkerLog {
  event: 'done' | 'failed' | 'again' | 'cancelled' | 'lost' | 'schedule-failed' | 'poll-failed';
  job?: string;
  org?: string;
  kind?: string;
  error?: string;
}
export interface WorkerOptions {
  db: Db;
  handlers: Record<string, Handler>;
  schedules?: Record<string, Schedule>;
  atOnce?: number;
  /** The most that one organisation may have running, over every worker. */
  share?: number;
  leaseSeconds?: number;
  pollMs?: number;
  /** How long to wait before the second try. Each later one waits four times longer. */
  againMs?: number;
  log?: (entry: WorkerLog) => void;
}

/** What has waited for more than 15 minutes, whoever's it is. */
export const late = (db: Db) =>
  db.withoutTenant((tx) =>
    tx.execute<{ kind: string; jobs: number; minutes: number }>(sql`select * from churngrid.jobs_late()`),
  );

const UNKNOWN =
  'Something went wrong on our side and the work stopped. Try again, and get in touch if it keeps happening.';

export class Worker {
  readonly #o: Required<Omit<WorkerOptions, 'log'>> & Pick<WorkerOptions, 'log'>;
  readonly #stop = new AbortController();
  readonly #running = new Set<Promise<void>>();
  #loop: Promise<void> | undefined;

  constructor(options: WorkerOptions) {
    this.#o = {
      schedules: {},
      atOnce: 4,
      share: 2,
      leaseSeconds: 30,
      pollMs: 1000,
      againMs: 5000,
      ...options,
    };
  }

  start(): this {
    this.#loop ??= this.#poll();
    return this;
  }

  /** Lets go of everything at once. Unfinished jobs go back to waiting, and keep their tries and the parts that were done. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#loop;
    await Promise.allSettled(this.#running);
  }

  async #poll(): Promise<void> {
    while (!this.#stop.signal.aborted) {
      let found = false;
      try {
        await this.#schedules();
        while (this.#running.size < this.#o.atOnce && !this.#stop.signal.aborted) {
          const lease = randomUUID();
          const [next] = await this.#o.db.withoutTenant((tx) =>
            tx.execute<{ id: string; org_id: string; workspace_id: string }>(
              sql`select * from churngrid.job_claim(${sql.param(Object.keys(this.#o.handlers))}::text[], ${lease}, ${this.#o.leaseSeconds}, ${this.#o.share})`,
            ),
          );
          if (!next) break;
          found = true;
          this.#track(this.#do(next.id, next.org_id, next.workspace_id, lease));
        }
      } catch (error) {
        this.#o.log?.({ event: 'poll-failed', error: nameOf(error) });
      }
      // Looks again at once after finding something, or when a place comes free
      if (!found || this.#running.size >= this.#o.atOnce)
        await Promise.race([
          pause(this.#o.pollMs, this.#stop.signal),
          ...(this.#running.size >= this.#o.atOnce ? this.#running : []),
        ]);
    }
  }

  #track(work: Promise<void>): void {
    const kept = work.finally(() => this.#running.delete(kept));
    this.#running.add(kept);
  }

  async #do(id: string, orgId: string, workspaceId: string, lease: string): Promise<void> {
    const { db, leaseSeconds, log } = this.#o;
    // Nothing is read before the tenant is bound (SEC-4)
    const system: Required<Tenant> = {
      orgId,
      workspaceId,
      actor: { kind: 'system', id: 'worker', route: 'Schedule', address: null },
    };
    const row = await db.withTenant(system, (tx) => job(tx, id));
    if (!row) return;
    const tenant: Required<Tenant> = { ...system, actor: row.actor as Actor };
    const say = (event: WorkerLog['event'], error?: string) =>
      log?.({ event, job: id, org: orgId, kind: row.kind, ...(error ? { error } : {}) });
    const ours = and(eq(jobs.id, id), eq(jobs.lease, lease));
    const ending = new AbortController();
    const signal = AbortSignal.any([ending.signal, this.#stop.signal]);
    const free = { lease: null, leaseUntil: null };
    const done = { ...free, finishedAt: sql`now()` };
    /** It was not the fault of the job, so this does not count as a try. */
    const back = { ...free, status: 'waiting', tries: sql`greatest(0, ${jobs.tries} - 1)` } as const;
    const change = async (tx: Tx, values: Parameters<ReturnType<Tx['update']>['set']>[0]) => {
      const changed = await tx.update(jobs).set(values).where(ours).returning({ cancelAsked: jobs.cancelAsked });
      if (!changed[0]) throw new Stopped('lost');
      return changed[0];
    };

    let percent = row.progress;
    let doing = row.doing;
    let cancelled = false;
    const beat = setInterval(
      () => {
        db.withTenant(tenant, (tx) =>
          change(tx, { leaseUntil: sql`now() + make_interval(secs => ${leaseSeconds})`, progress: percent, doing }),
        ).then(
          ({ cancelAsked }) => {
            if (!cancelAsked) return;
            cancelled = true;
            ending.abort();
          },
          (error) => {
            if (error instanceof Stopped) ending.abort();
          },
        );
      },
      Math.min((leaseSeconds * 1000) / 3, 2000),
    );

    const handler = this.#o.handlers[row.kind];
    const stages = row.stages as Record<string, Json>;
    const work: Work = {
      id,
      tenant,
      refs: row.refs as Refs,
      signal,
      progress(value, words) {
        percent = Math.round(Math.min(100, Math.max(0, value)));
        doing = words?.slice(0, 200) ?? doing;
      },
      async stage(name, run, save) {
        if (name in stages) return stages[name] as Awaited<ReturnType<typeof run>>;
        signal.throwIfAborted();
        await db.withTenant(tenant, (tx) => change(tx, { stage: name, progress: percent }));
        const value = await run();
        signal.throwIfAborted();
        await db.withTenant(tenant, async (tx) => {
          await save?.(tx, value);
          await change(tx, { stages: sql`${jobs.stages} || ${JSON.stringify({ [name]: value })}::jsonb` });
        });
        stages[name] = value;
        return value;
      },
    };

    const end = (how: 'failed' | 'cancelled', problem: string | null) =>
      db.withTenant(tenant, async (tx) => {
        await handler?.stopped?.(tx, tenant, how, problem, row.refs as Refs);
        await change(tx, { ...done, status: how, problem });
      });
    try {
      if (!handler) throw new CannotDo('This kind of work is not available.');
      if (row.cancelAsked) {
        cancelled = true;
        throw new Stopped();
      }
      // It was picked up again too often, because its worker died each time
      if (row.tries > row.mostTries) throw new CannotDo(UNKNOWN);
      // Somebody may have asked it to stop before the handler could listen for that
      signal.throwIfAborted();
      const { result, save } = await handler.run(work);
      signal.throwIfAborted();
      await db.withTenant(tenant, async (tx) => {
        await save?.(tx);
        await change(tx, { ...done, status: 'done', progress: 100, result: result ?? null });
      });
      say('done');
    } catch (error) {
      try {
        if (cancelled) {
          await end('cancelled', null);
          say('cancelled');
        } else if (this.#stop.signal.aborted) {
          await db.withTenant(tenant, (tx) => change(tx, back));
          say('again', 'stopping');
        } else if (error instanceof Stopped || ending.signal.aborted) say('lost');
        else if (error instanceof CannotDo) {
          await end('failed', error.message);
          say('failed', 'CannotDo');
        } else if (error instanceof NotYet) {
          await db.withTenant(tenant, (tx) =>
            change(tx, { ...back, runAfter: sql`now() + make_interval(secs => ${this.#o.againMs / 1000})` }),
          );
          say('again', 'NotYet');
        } else if (row.tries >= row.mostTries) {
          await end('failed', error instanceof TryAgain ? null : UNKNOWN);
          say('failed', nameOf(error));
        } else {
          const patience = error instanceof TryAgain ? 12 : 1;
          const wait = (patience * this.#o.againMs * 4 ** (row.tries - 1)) / 1000;
          await db.withTenant(tenant, (tx) =>
            change(tx, { ...free, status: 'waiting', runAfter: sql`now() + make_interval(secs => ${wait})` }),
          );
          say('again', nameOf(error));
        }
      } catch (second) {
        // The database cannot be reached or another worker has it. The lease runs out and somebody picks it up
        say('lost', nameOf(second));
      }
    } finally {
      clearInterval(beat);
    }
  }

  async #schedules(): Promise<void> {
    for (const [name, schedule] of Object.entries(this.#o.schedules)) {
      const lease = randomUUID();
      const taken = await this.#o.db.withoutTenant(async (tx) => {
        await tx.insert(schedules).values({ name }).onConflictDoNothing();
        return tx.execute(sql`update ${schedules} set lease = ${lease}, lease_until = now() + interval '10 minutes'
          where name = ${name} and due_at <= now() and (lease_until is null or lease_until < now()) returning name`);
      });
      if (taken.length === 0) continue;
      this.#track(
        schedule
          .run(this.#stop.signal)
          .then(
            () => sql`due_at = now() + make_interval(secs => ${schedule.everySeconds}), last_ok_at = now()`,
            (error) => {
              this.#o.log?.({ event: 'schedule-failed', kind: name, error: nameOf(error) });
              // Soon again, but not at once
              return sql`due_at = now() + interval '1 minute'`;
            },
          )
          .then((next) =>
            this.#o.db.withoutTenant((tx) =>
              tx.execute(
                sql`update ${schedules} set ${next}, lease = null, lease_until = null where name = ${name} and lease = ${lease}`,
              ),
            ),
          )
          .then(
            () => undefined,
            () => undefined,
          ),
      );
    }
  }
}

/** The kind of error only. Its message may quote data. */
const nameOf = (error: unknown) => (error instanceof Error ? error.name : typeof error);
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const timer = setTimeout(done, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });
