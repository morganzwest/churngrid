import { randomBytes } from 'node:crypto';
import { Fault, newId, WEBHOOK_EVENTS, type WebhookEvent } from '@churngrid/contract';
import { and, type Db, desc, eq, gt, schema, sql, type Tx } from '@churngrid/db';
import { EgressError, type Outside, portOk } from '@churngrid/egress';
import { append } from '@churngrid/ledger';
import { over } from '@churngrid/notifications';
import type { Vault } from '@churngrid/vault';
import { addressOf, sealAddress } from './address.ts';
import { arrived, bodyOf, call, headersFor, type Said } from './call.ts';
import { giveUp, KEPT, pause, WORKS, type Workspace } from './send.ts';

const { webhooks, webhookCalls, workspaces } = schema;
const MOST = 20;

export interface Call {
  id: string;
  type: WebhookEvent;
  test: boolean;
  status: 'waiting' | 'sent' | 'failed';
  tries: number;
  at: Date;
  triedAt: Date | null;
  /** When it is tried next. Null once it has ended, and while it is on its way. */
  nextAt: Date | null;
  answer: number | null;
  problem: Said['problem'];
}
export interface Row {
  id: string;
  url: string;
  events: WebhookEvent[];
  /** The last means that ChurnGrid paused it, because every call failed for a day. */
  status: 'active' | 'failing' | 'paused' | 'stopped';
  /** The last one that something came of. */
  last: Call | null;
}
/** Everything about one test call, so that somebody can write the other side by it. */
export interface TestCall {
  url: string;
  headers: Record<string, string>;
  body: string;
  answer: number | null;
  problem: Said['problem'];
  ms: number;
}

const wrong = (...errors: { field: string; message: string }[]) =>
  new Fault('the-form-has-problems', 'Some of this needs changing.', { errors });
const wrongUrl = (message: string) => wrong({ field: 'url', message });
const hostOf = (url: string) => new URL(url).host;

/** The address, or what is wrong with it. */
function addressIn(text: string): URL | string {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : undefined;
  if (url?.protocol !== 'https:') return 'Enter a full address that starts with https://.';
  if (url.username || url.password) return 'Leave the user name and password out of the address.';
  url.hash = '';
  if (url.href.length > 2000) return 'Use at most 2,000 characters.';
  if (!portOk('web', Number(url.port || 443))) return 'Use port 443 or 8443.';
  return url;
}

/** Addresses that are told when something happens (13.3 in the plan). */
export class Webhooks {
  readonly #db: Db;
  readonly #vault: Vault;
  readonly #outside: Outside;
  constructor(o: { db: Db; vault: Vault; outside: Outside }) {
    this.#db = o.db;
    this.#vault = o.vault;
    this.#outside = o.outside;
  }

  async list(tenant: Workspace): Promise<{ hooks: Row[] }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const rows = await tx.select().from(webhooks).orderBy(desc(webhooks.createdAt));
      const last = await tx
        .selectDistinctOn([webhookCalls.webhookId])
        .from(webhookCalls)
        .where(sql`${webhookCalls.answer} is not null or ${webhookCalls.problem} is not null`)
        .orderBy(webhookCalls.webhookId, desc(webhookCalls.triedAt));
      const hooks = [];
      for (const hook of rows) {
        const { id, events } = hook;
        const call = last.find((c) => c.webhookId === id);
        const url = await addressOf(this.#vault, tx, tenant, hook);
        hooks.push({ id, url, events, status: statusOf(hook), last: call ? shown(call, hook) : null });
      }
      return { hooks };
    });
  }

  /** The newest calls of the last seven days. */
  async calls(tenant: Workspace, id: string): Promise<{ calls: Call[] }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const hook = await one(tx, id);
      const rows = await tx
        .select()
        .from(webhookCalls)
        .where(and(eq(webhookCalls.webhookId, id), gt(webhookCalls.createdAt, new Date(Date.now() - KEPT))))
        .orderBy(desc(webhookCalls.createdAt))
        .limit(200);
      return { calls: rows.map((c) => shown(c, hook)) };
    });
  }

  /** Gives the secret, which is shown once. ChurnGrid keeps it and the address sealed, because it has to use them. */
  async add(tenant: Workspace, form: { url: string; events: WebhookEvent[] }): Promise<{ id: string; secret: string }> {
    const address = addressIn(form.url);
    const bad = typeof address === 'string';
    const errors = bad ? [{ field: 'url', message: address }] : [];
    if (form.events.length === 0) errors.push({ field: 'events', message: 'Choose at least one.' });
    if (bad || errors.length > 0) throw wrong(...errors);
    const { href: url, host } = address;
    await this.#mayCall(tenant, url);
    const id = newId('webhook');
    const secret = `whsec_${randomBytes(32).toString('base64url')}`;
    const { orgId, workspaceId } = tenant;
    const events = [...new Set(form.events)];
    await this.#db.withTenant(tenant, async (tx) => {
      // One at a time, or two of the same address could both find it free
      await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('no key update');
      const known = await tx.select({ url: webhooks.url, address: webhooks.address }).from(webhooks);
      for (const hook of known)
        if ((await addressOf(this.#vault, tx, tenant, hook)) === url)
          throw wrongUrl(
            'This address has a webhook already. To get a new secret or choose other events, remove that one first.',
          );
      if (known.length >= MOST)
        throw new Fault('not-allowed', `A workspace can have at most ${MOST} webhooks. Remove one first.`);
      const sealed = await this.#vault.seal(tx, tenant, 'webhook.secret', secret);
      const where = await sealAddress(this.#vault, tx, tenant, url);
      await tx.insert(webhooks).values({ id, orgId, workspaceId, address: where, events, secret: sealed });
      // The host only. What follows it is often a secret of its own
      await append(tx, tenant, { type: 'hook.changed', text: 'Webhook added', ref: id, detail: { host, events } });
    });
    return { id, secret };
  }

  /** Sends an example of the first thing it asked for, once, and gives back all of it. It works while paused too. */
  async test(tenant: Workspace, id: string): Promise<TestCall> {
    const { events, url, secret } = await this.#db.withTenant(tenant, async (tx) => {
      const hook = await one(tx, id);
      return {
        events: hook.events,
        url: await addressOf(this.#vault, tx, tenant, hook),
        secret: await this.#vault.open(tx, tenant, 'webhook.secret', hook.secret),
      };
    });
    const { orgId, workspaceId } = tenant;
    const [type = 'source.drift'] = events;
    const eventId = newId('event');
    const { data, goal } = WEBHOOK_EVENTS[type].example;
    const body = bodyOf(eventId, type, { workspace: workspaceId, goal, data, test: true });
    const headers = headersFor(secret, type, body);
    const started = Date.now();
    const said = await call(this.#outside, orgId, { url, headers, body });
    const status = arrived(said) ? 'sent' : 'failed';
    await this.#db.withTenant(tenant, async (tx) => {
      // It may have been removed while the call was under way
      await one(tx, id, true);
      const row = { webhookId: id, eventId, orgId, workspaceId, type, test: true, status, tries: 1, ...said } as const;
      await tx.insert(webhookCalls).values({ ...row, triedAt: new Date(started) });
      if (status === 'sent') await tx.update(webhooks).set(WORKS).where(eq(webhooks.id, id));
      await append(tx, tenant, { type: 'hook.changed', text: 'Webhook tested', ref: id, detail: { ...said } });
    });
    return { url, headers, body, ...said, ms: Date.now() - started };
  }

  async pause(tenant: Workspace, id: string): Promise<void> {
    await this.#change(tenant, id, 'Webhook paused', async (tx, hook) => {
      if (hook.pausedAt) return false;
      await pause(tx, id, 'hand');
      return true;
    });
  }
  async resume(tenant: Workspace, id: string): Promise<void> {
    await this.#change(tenant, id, 'Webhook resumed', async (tx, hook) => {
      if (!hook.pausedAt) return false;
      // Something may have happened at the moment it was paused
      await giveUp(tx, id);
      await over(tx, id);
      await tx
        .update(webhooks)
        .set({ ...WORKS, pausedAt: null, pausedBy: null })
        .where(eq(webhooks.id, id));
      return true;
    });
  }
  /** The secret and the address go with it, and so does what was still waiting. */
  async remove(tenant: Workspace, id: string): Promise<void> {
    await this.#change(tenant, id, 'Webhook removed', async (tx, hook) => {
      await tx.delete(webhooks).where(eq(webhooks.id, id));
      await over(tx, id);
      await this.#vault.discard(tx, hook.secret);
      if (hook.address) await this.#vault.discard(tx, hook.address);
      return true;
    });
  }

  async #change(
    tenant: Workspace,
    id: string,
    text: string,
    work: (tx: Tx, hook: Hook) => Promise<boolean>,
  ): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      const hook = await one(tx, id, true);
      // It can be paused and removed without the keys, and the trail then only says less
      const url = await addressOf(this.#vault, tx, tenant, hook).catch(() => undefined);
      const detail = url && { detail: { host: hostOf(url) } };
      if (await work(tx, hook)) await append(tx, tenant, { type: 'hook.changed', text, ref: id, ...detail });
    });
  }

  /** Asks the guard whether ChurnGrid may go there. It is asked again at every call. */
  async #mayCall(tenant: Workspace, url: string): Promise<void> {
    const { hostname, port, host } = new URL(url);
    try {
      const socket = await this.#outside.connect(
        { org: tenant.orgId, job: null },
        'web',
        hostname.replace(/^\[|\]$/g, ''),
        Number(port || 443),
      );
      socket.destroy();
    } catch (error) {
      if (!(error instanceof EgressError)) throw error;
      const { problem } = error;
      if (problem === 'name-not-found') throw wrongUrl(`Nothing on the internet is called ${hostname}.`);
      if (problem === 'address-refused') {
        await this.#db.withTenant(tenant, (tx) =>
          append(tx, tenant, { type: 'access.denied', text: 'Refused an unsafe webhook address', detail: { host } }),
        );
        throw wrongUrl(
          'This address is in a private network, where ChurnGrid does not go. Use one that can be reached from the internet.',
        );
      }
      if (problem === 'too-many')
        throw new Fault('too-many-requests', 'Many connections are open at this moment. Try again in a few seconds.', {
          wait: 10,
        });
      // It may not have been started yet. The calls will tell
      if (problem !== 'connection-failed' && problem !== 'timed-out') throw error;
    }
  }
}

type Hook = typeof webhooks.$inferSelect;
/** One webhook. Held from here on for whoever is about to change it. */
async function one(tx: Tx, id: string, held = false): Promise<Hook> {
  const found = tx.select().from(webhooks).where(eq(webhooks.id, id));
  const [row] = await (held ? found.for('no key update') : found);
  if (!row) throw new Fault('not-found', 'This webhook has been removed.');
  return row;
}
const statusOf = ({ pausedAt, pausedBy, failures }: Hook): Row['status'] => {
  if (pausedAt) return pausedBy === 'hand' ? 'paused' : 'stopped';
  return failures > 0 ? 'failing' : 'active';
};
function shown(c: typeof webhookCalls.$inferSelect, { holdUntil, pausedAt }: Hook): Call {
  const now = new Date();
  const next = holdUntil && holdUntil > c.runAt ? holdUntil : c.runAt;
  const underWay = c.leaseUntil !== null && c.leaseUntil > now;
  // Something may have happened at the moment it was paused. That is not sent either
  const status = c.status === 'waiting' && pausedAt && !underWay ? 'failed' : c.status;
  return {
    id: c.eventId,
    type: c.type,
    test: c.test,
    status,
    tries: c.tries,
    at: c.createdAt,
    nextAt: status === 'waiting' && next > now && !underWay ? next : null,
    triedAt: c.triedAt,
    answer: c.answer,
    problem: c.problem as Said['problem'],
  };
}
