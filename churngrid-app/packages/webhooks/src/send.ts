import { CALL_PROBLEMS, newId, type WebhookData, type WebhookEvent } from '@churngrid/contract';
import { and, type Db, eq, gte, isNull, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import type { Outside } from '@churngrid/egress';
import { append } from '@churngrid/ledger';
import { tell } from '@churngrid/notifications';
import type { Vault } from '@churngrid/vault';
import { addressOf } from './address.ts';
import { arrived, bodyOf, call, headersFor, type Said } from './call.ts';

const { webhooks, webhookCalls } = schema;
export type Workspace = Required<Tenant>;
const MINUTE = 60_000;
/** How long one call is tried for (FR-129), and how long to wait after each try. */
const PATIENCE = 24 * 60 * MINUTE;
const WAITS = [1, 5, 15, 60, 180, 360].map((minutes) => minutes * MINUTE);
/** After so many failures in a row, only one call at a time finds out whether the address works again. */
const DOUBTFUL = 5;
/** Over every organisation, and for one. */
const AT_ONCE = 20;
const SHARE = 4;
/** Longer than one call can take, so that two workers never make the same one at the same time. */
const LEASE_SECONDS = 90;
/** How long a call is kept. */
export const KEPT = 7 * 24 * 60 * MINUTE;

/**
 * Tells every address that asked for this. In the same transaction as what happened, so either both are kept or neither
 * is. A call may arrive twice or out of order, and `id` and `at` in the body tell.
 */
export async function emit<E extends WebhookEvent>(
  tx: Tx,
  tenant: Workspace,
  event: { type: E; goal: string | null; data: WebhookData<E> },
): Promise<void> {
  const { orgId, workspaceId } = tenant;
  const { type, goal, data } = event;
  const asked = await tx
    .select({ id: webhooks.id })
    .from(webhooks)
    .where(and(isNull(webhooks.pausedAt), sql`${type} = any(${webhooks.events})`))
    // Never waits, whatever this transaction holds already. One that is being removed at this moment is left out
    .for('key share', { skipLocked: true });
  if (asked.length === 0) return;
  const eventId = newId('event');
  const body = bodyOf(eventId, type, { workspace: workspaceId, goal, data });
  await tx
    .insert(webhookCalls)
    .values(asked.map(({ id }) => ({ webhookId: id, eventId, orgId, workspaceId, type, body })));
}

export interface SendParts {
  db: Db;
  vault: Vault;
  /** Waits ten seconds for an answer and no more. A receiver should answer first and work afterwards. */
  outside: Outside;
  log?: (entry: { event: 'webhook-failed'; org: string; error: string }) => void;
}
/** Forgets calls after a week, over every organisation. */
export const tidy = (db: Db): Promise<void> =>
  db.withoutTenant(async (tx) => void (await tx.execute(sql`select churngrid.webhook_tidy()`)));

interface Claimed extends Record<string, unknown> {
  webhook_id: string;
  event_id: string;
  org_id: string;
  workspace_id: string;
}

/** Makes every call that is due, several at once, and ends when there is none left. */
export async function sendDue(o: SendParts, signal?: AbortSignal): Promise<void> {
  const running = new Set<Promise<void>>();
  // Long enough to be worth it, and short enough for the worker's own watch over its schedules
  const until = Date.now() + 5 * MINUTE;
  try {
    while (!signal?.aborted && Date.now() < until) {
      // One of these can end while the next is asked for. What had to wait for it is due then, so it is asked for again
      const before = running.size;
      const [next] =
        running.size < AT_ONCE
          ? await o.db.withoutTenant((tx) =>
              tx.execute<Claimed>(sql`select * from churngrid.webhook_claim(${LEASE_SECONDS}, ${SHARE})`),
            )
          : [];
      if (next) {
        // If the database is away, its lease runs out and it is tried again
        const work = deliver(o, next)
          .catch((error) => o.log?.({ event: 'webhook-failed', org: next.org_id, error: (error as Error).name }))
          .finally(() => running.delete(work));
        running.add(work);
      } else if (before === 0) return;
      // Something may have become due meanwhile, so it does not wait for the slowest
      else if (running.size > 0) await Promise.race([...running, new Promise((done) => setTimeout(done, 1000))]);
    }
  } finally {
    await Promise.all(running);
  }
}

async function deliver(o: SendParts, claimed: Claimed): Promise<void> {
  const { webhook_id: webhookId, event_id: eventId, org_id: orgId, workspace_id: workspaceId } = claimed;
  const tenant: Workspace = {
    orgId,
    workspaceId,
    actor: { kind: 'system', id: 'worker', route: 'Schedule', address: null },
  };
  const said = await make(o, tenant, webhookId, eventId).catch((error): Said => {
    o.log?.({ event: 'webhook-failed', org: orgId, error: (error as Error).name });
    return { answer: null, problem: 'own-fault' };
  });
  if (said) await o.db.withTenant(tenant, (tx) => settle(o.vault, tx, tenant, webhookId, eventId, said));
}

/** Makes one call. Nothing, if somebody has paused or removed it meanwhile. */
async function make(o: SendParts, tenant: Workspace, webhookId: string, eventId: string): Promise<Said | undefined> {
  const found = await o.db.withTenant(tenant, async (tx) => {
    const [row] = await tx
      .select({ hook: webhooks, type: webhookCalls.type, body: webhookCalls.body })
      .from(webhookCalls)
      .innerJoin(webhooks, eq(webhooks.id, webhookCalls.webhookId))
      .where(and(eq(webhookCalls.webhookId, webhookId), eq(webhookCalls.eventId, eventId)));
    if (!row?.body) return undefined;
    const { hook, type, body } = row;
    const url = await addressOf(o.vault, tx, tenant, hook);
    return { url, type, body, secret: await o.vault.open(tx, tenant, 'webhook.secret', hook.secret) };
  });
  if (!found) return undefined;
  const { url, secret, type, body } = found;
  return call(o.outside, tenant.orgId, { url, body, headers: headersFor(secret, type, body) });
}

/** What a webhook is like when nothing is wrong with it. */
export const WORKS = { failures: 0, holdUntil: null };
/** Writes down what came of a call, and when to try again. */
async function settle(
  vault: Vault,
  tx: Tx,
  tenant: Workspace,
  webhookId: string,
  eventId: string,
  said: Said,
): Promise<void> {
  const mine = and(eq(webhookCalls.webhookId, webhookId), eq(webhookCalls.eventId, eventId));
  // The address first and the call second, in the order that pausing takes them
  const [hook] = await tx.select().from(webhooks).where(eq(webhooks.id, webhookId)).for('no key update');
  const [row] = await tx.select().from(webhookCalls).where(mine);
  if (!hook || !row || row.status === 'sent') return;
  const now = Date.now();
  if (arrived(said)) {
    await tx
      .update(webhookCalls)
      .set({ ...said, status: 'sent', body: null, leaseUntil: null })
      .where(mine);
    await tx.update(webhooks).set(WORKS).where(eq(webhooks.id, webhookId));
    return;
  }
  // It was paused while this was under way, so there is no next time
  if (row.status === 'failed') {
    await tx.update(webhookCalls).set(said).where(mine);
    return;
  }
  const end = row.createdAt.getTime() + PATIENCE;
  const over = now >= end;
  // That says nothing about the address
  const ours = said.answer === null && !((said.problem ?? '') in CALL_PROBLEMS);
  const next = ours ? now + MINUTE / 2 : now + waitAfter(row.tries);
  await tx
    .update(webhookCalls)
    .set({
      ...said,
      leaseUntil: null,
      tries: ours ? row.tries - 1 : row.tries,
      // The last try is at the very end
      ...(over ? { status: 'failed', body: null } : { runAt: new Date(Math.min(next, end)) }),
    })
    .where(mine);
  if (ours) return;
  const failures = hook.failures + 1;
  const hold = Math.min(waitAfter(failures - DOUBTFUL + 1), 60 * MINUTE);
  await tx
    .update(webhooks)
    .set({ failures, holdUntil: failures < DOUBTFUL ? null : new Date(now + hold) })
    .where(eq(webhooks.id, webhookId));
  if (!over || failures < DOUBTFUL) return;
  // One call that fails alone may be the fault of the receiver's code. With few failures, ChurnGrid itself was off
  const [other] = await tx
    .select({ id: webhookCalls.eventId })
    .from(webhookCalls)
    .where(
      and(
        eq(webhookCalls.webhookId, webhookId),
        eq(webhookCalls.status, 'sent'),
        gte(webhookCalls.triedAt, row.createdAt),
      ),
    )
    .limit(1);
  if (!other) {
    await pause(tx, webhookId, 'failures');
    await tell(tx, tenant, { kind: 'hook.paused', ref: webhookId });
    await append(tx, tenant, {
      type: 'hook.changed',
      text: 'Webhook paused, because every call failed for 24 hours',
      ref: webhookId,
      detail: { host: new URL(await addressOf(vault, tx, tenant, hook)).host },
    });
  }
}
const waitAfter = (tries: number) => WAITS[Math.min(tries, WAITS.length) - 1] ?? 0;

/** Nothing is sent while it is paused, and what waited is not sent later. By then it would be old news. */
export async function pause(tx: Tx, id: string, by: 'hand' | 'failures'): Promise<void> {
  await tx.update(webhooks).set({ pausedAt: new Date(), pausedBy: by }).where(eq(webhooks.id, id));
  await giveUp(tx, id);
}

export async function giveUp(tx: Tx, id: string): Promise<void> {
  await tx
    .update(webhookCalls)
    .set({ status: 'failed', body: null, leaseUntil: null })
    .where(and(eq(webhookCalls.webhookId, id), eq(webhookCalls.status, 'waiting')));
}
