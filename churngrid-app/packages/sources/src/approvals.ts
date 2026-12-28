import { createHash, randomBytes } from 'node:crypto';
import { APPROVED_AT, type App, BooksError, Line, type Tokens } from '@churngrid/books';
import { APPROVED, APPROVED_KINDS, type ApprovedKind, Fault, isApproved, isBooks, newId } from '@churngrid/contract';
import { and, type Db, eq, gt, lt, lte, or, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import type { Outside } from '@churngrid/egress';
import { append } from '@churngrid/ledger';
import { tell } from '@churngrid/notifications';
import { enqueue } from '@churngrid/queue';
import type { Vault } from '@churngrid/vault';
import { problemOf } from './problems.ts';
import { countTest } from './tries.ts';

const { approvalTrips: trips, connections, sources } = schema;
type Connection = typeof connections.$inferSelect;
type Workspace = Required<Tenant>;
const MINUTE = 60_000;
/** A service may accept the keys from before for a while when its answer with new ones was lost. Not for an hour. */
const SOON = 10 * MINUTE;
const DAY = 24 * 60 * MINUTE;
/** How long somebody may take to approve ChurnGrid over there. */
const TRIP = 30 * MINUTE;
/** A token that ends sooner than this is not used for anything new. */
const SPARE = MINUTE;
/** A transaction is held open while a token is renewed, so that nobody else renews it too. This is under its limit. */
const RENEWING = 20_000;

export interface ApprovalParts {
  db: Db;
  vault: Vault;
  outside: Pick<Outside, 'send'>;
  /** Where people open ChurnGrid. */
  address: string;
  /** The app that whoever runs this installation has made at each service. Without one, nobody can connect it. */
  apps: Partial<Record<ApprovedKind, App>>;
  /** Where somebody approves ChurnGrid instead, followed by the kind. Only a stand-in is anywhere else. */
  page?: string;
}

const hashOf = (secret: string) => createHash('sha256').update(secret).digest();
const kindOf = ({ kind }: Pick<Connection, 'kind'>): ApprovedKind => {
  if (!isApproved(kind)) throw new Error('Nobody approves this');
  return kind;
};

/**
 * The approvals that somebody gave in an accounting system or at Google (FR-139, FR-175). Nobody types a password. What
 * opens the books or the sheet is sealed, renewed as often as it takes, and forgotten with the source.
 */
export class Approvals {
  readonly #o: ApprovalParts;
  constructor(o: ApprovalParts) {
    this.#o = o;
  }

  /** What can be connected in this installation. */
  get kinds(): ApprovedKind[] {
    return APPROVED_KINDS.filter((kind) => this.#o.apps[kind]);
  }

  /** The address over there where ChurnGrid is approved. What comes back fits only this person and this workspace. */
  async begin(tenant: Workspace, kind: ApprovedKind): Promise<{ address: string }> {
    const app = this.#app(kind);
    const { orgId, workspaceId, actor } = tenant;
    const secret = randomBytes(32).toString('base64url');
    await this.#o.db.withTenant(tenant, async (tx) => {
      // Nobody is on two trips at once, and nobody who left comes back for an old one
      await tx.delete(trips).where(or(eq(trips.person, actor.id), lt(trips.createdAt, new Date(Date.now() - TRIP))));
      await tx.insert(trips).values({ hash: hashOf(secret), orgId, workspaceId, person: actor.id, kind });
    });
    // A service knows one address to come back to, for everybody. The page there finds the workspace in this
    const to = new URL(APPROVED_AT[kind].approval(app, this.#back, [orgId, workspaceId, secret].join('.')));
    return { address: this.#o.page ? `${this.#o.page}/${kind}${to.search}` : to.href };
  }

  /** Somebody is back with a code. It is worth nothing to anybody else, or in another workspace, or a second time. */
  async finish(
    tenant: Workspace,
    form: { code: string; state: string; company?: string | undefined },
  ): Promise<{ id: string; kind: ApprovedKind }> {
    const { orgId, workspaceId, actor } = tenant;
    const [org, workspace, secret = ''] = form.state.split('.');
    const trip = await this.#o.db.withTenant(tenant, async (tx) => {
      const mine = and(eq(trips.hash, hashOf(secret)), eq(trips.person, actor.id));
      const since = gt(trips.createdAt, new Date(Date.now() - TRIP));
      const [found] = await tx.delete(trips).where(and(mine, since)).returning();
      if (found) await countTest(tx, orgId);
      return found;
    });
    if (!trip || org !== orgId || workspace !== workspaceId)
      throw new Fault('link-not-valid', 'This approval has run out or was used already. Connect it again.');
    const { kind } = trip;
    const service = APPROVED_AT[kind];
    const line = new Line(this.#o.outside, { org: orgId, job: null });
    const { tokens, company } = await service
      .exchange(line, this.#app(kind), form.code, this.#back)
      .then(async (tokens) => {
        const read = line.read(async () => tokens.access);
        const company = await service.company(read, tokens, form.company);
        // It is of no use here. What went wrong matters more than whether it could be given back
        if (!company) await service.end(line, this.#app(kind), tokens, read, '').catch(() => {});
        return { tokens, company };
      })
      .catch((error) => {
        throw said(kind, error);
      });
    if (!company) throw new Fault('not-allowed', notOne(kind));
    const id = newId('connection');
    await this.#o.db.withTenant(tenant, async (tx) => {
      const credential = await this.#seal(tx, tenant, tokens);
      const jobId = await enqueue(tx, tenant, { kind: 'connect', refs: { connection: id } });
      const { host } = service;
      const [database, username, account = null] = [company.name.slice(0, 128), company.id, company.account];
      await tx.insert(connections).values({
        ...{ id, orgId, workspaceId, person: actor.id, kind, host, port: 443, database, username, credential, jobId },
        account,
        checkAt: new Date(Date.now() + DAY),
      });
      const text = `ChurnGrid approved in ${APPROVED[kind]}, to read ${isBooks(kind) ? 'sales invoices' : 'one sheet'}`;
      await append(tx, tenant, { type: 'source.approved', text, ref: id });
    });
    return { id, kind };
  }

  /** Reads what a connection opens, however long that takes. */
  read(tenant: Workspace, row: Connection, jobId: string | null, signal?: AbortSignal) {
    const line = new Line(this.#o.outside, { org: tenant.orgId, job: jobId });
    let held: Tokens | undefined;
    return line.read(async (another) => {
      if (another || !held || held.until < Date.now() + SPARE)
        held = await this.#open(tenant, row.id, line, another ? held?.access : undefined).catch(async (error) => {
          if (error instanceof BooksError && error.problem === 'away')
            await this.#o.db.withTenant(tenant, (tx) =>
              tx
                .update(connections)
                .set({ checkAt: new Date(Date.now() + SOON) })
                .where(and(eq(connections.id, row.id), eq(connections.status, 'used'))),
            );
          throw error;
        });
      return held.access;
    }, signal);
  }

  /** Tokens that work. They are renewed when they are about to end, or when `spent` is still the newest. */
  async #open(tenant: Workspace, id: string, line: Line, spent?: string): Promise<Tokens> {
    const { db, vault } = this.#o;
    return db.withTenant(tenant, async (tx) => {
      // Somebody who comes at the same moment waits here, and then finds the new ones
      const [row] = await tx.select().from(connections).where(eq(connections.id, id)).for('update');
      if (!row?.credential) throw new BooksError('ended');
      const now = await this.#tokens(tx, tenant, row);
      if (now.until >= Date.now() + SPARE && now.access !== spent) return now;
      const kind = kindOf(row);
      const app = this.#o.apps[kind];
      if (!app) throw new BooksError('app');
      const next = await soon(APPROVED_AT[kind].renew(line, app, now.refresh));
      const credential = await this.#seal(tx, tenant, next);
      await tx
        .update(connections)
        .set({ credential, checkAt: new Date(Date.now() + DAY) })
        .where(eq(connections.id, id));
      await vault.discard(tx, row.credential);
      return next;
    });
  }

  /**
   * Looks once a day whether each approval still stands (FR-139). It also keeps alive what would run out if nobody used
   * it, as for a source that is copied by hand.
   */
  async checkDue(signal: AbortSignal): Promise<void> {
    const due = await this.#o.db.withoutTenant((tx) =>
      tx.execute<{ org_id: string; workspace_id: string; id: string }>(sql`select * from churngrid.approvals_due(100)`),
    );
    const failed: unknown[] = [];
    for (const { org_id, workspace_id, id } of due) {
      if (signal.aborted) return;
      const actor = { kind: 'system', id: 'worker', route: 'Schedule', address: null } as const;
      // One that cannot be looked at does not keep the others from it
      await this.#check({ orgId: org_id, workspaceId: workspace_id, actor }, id, signal).catch((e) => failed.push(e));
    }
    if (failed.length) throw failed[0];
  }

  async #check(tenant: Workspace, id: string, signal: AbortSignal): Promise<void> {
    const [row] = await this.#o.db.withTenant(tenant, (tx) =>
      tx
        .update(connections)
        // For whatever goes wrong here
        .set({ checkAt: new Date(Date.now() + SOON) })
        .where(and(eq(connections.id, id), eq(connections.status, 'used'), lte(connections.checkAt, sql`now()`)))
        .returning(),
    );
    if (!row) return;
    const kind = kindOf(row);
    const stands = await APPROVED_AT[kind].still(this.read(tenant, row, null, signal), row.username).catch((error) => {
      if (!(error instanceof BooksError)) throw error;
      // Not to be reached is no answer, nor is an app that whoever runs this installation has to put right
      return error.problem === 'ended' || error.problem === 'denied' ? false : undefined;
    });
    if (stands === undefined) return;
    await this.#o.db.withTenant(tenant, async (tx) => {
      const next = { checkAt: stands ? new Date(Date.now() + DAY) : null };
      const { refusal: problem } = problemOf('sign-in-refused', row);
      // The source first, as whoever removes it does. One that is being copied finds out by itself
      const [source] = stands
        ? []
        : await tx
            .update(sources)
            .set({ status: 'failed', problem, dueAt: null })
            .where(and(eq(sources.connectionId, id), eq(sources.status, 'ok')))
            .returning({ id: sources.id });
      await tx.update(connections).set(next).where(eq(connections.id, id));
      const text = `${APPROVED[kind]} no longer lets ChurnGrid in`;
      if (!source) return;
      // Before the entry in the audit trail, which holds up everybody else's
      await tell(tx, tenant, { kind: 'source.failed', ref: source.id });
      await append(tx, tenant, { type: 'source.failed', text, ref: source.id });
    });
  }

  /**
   * For a connection that is being forgotten in this transaction. What it gives back is done afterwards, and takes the
   * approval back over there too, unless another source lives by it, here or in another organisation.
   */
  async leaving(tx: Tx, tenant: Workspace, row: Pick<Connection, 'kind' | 'username' | 'account' | 'credential'>) {
    const kind = kindOf(row);
    const app = this.#o.apps[kind];
    if (!app || !row.credential) return async () => {};
    let tokens = await this.#tokens(tx, tenant, row);
    const line = new Line(this.#o.outside, { org: tenant.orgId, job: null });
    const service = APPROVED_AT[kind];
    const access = async (another?: boolean) => {
      if (another || tokens.until < Date.now() + SPARE) tokens = await service.renew(line, app, tokens.refresh);
      return tokens.access;
    };
    return async () => {
      // Asked now, so that of two that are removed at once the second gives it back
      const [used] = await this.#o.db.withoutTenant((tx) =>
        tx.execute<{ still: boolean }>(
          sql`select churngrid.approval_used(${kind}, ${row.account ?? row.username}) as still`,
        ),
      );
      if (used?.still) return;
      try {
        await access();
        await service.end(line, app, tokens, line.read(access), row.username);
      } catch (error) {
        // The tokens are gone from here, so ChurnGrid cannot come back whatever happened over there
        if (!(error instanceof BooksError)) throw error;
      }
    };
  }

  async #tokens(tx: Tx, tenant: Workspace, { credential }: Pick<Connection, 'credential'>): Promise<Tokens> {
    return JSON.parse(await this.#o.vault.open(tx, tenant, 'source.credential', credential ?? ''));
  }
  #seal(tx: Tx, tenant: Workspace, tokens: Tokens): Promise<string> {
    return this.#o.vault.seal(tx, tenant, 'source.credential', JSON.stringify(tokens));
  }
  get #back() {
    return new URL('/books/connected', this.#o.address).href;
  }
  #app(kind: ApprovedKind): App {
    const app = this.#o.apps[kind];
    if (!app)
      throw new Fault(
        'not-allowed',
        `${APPROVED[kind]} cannot be connected here yet. Ask whoever runs ChurnGrid for you to set it up.`,
      );
    return app;
  }
}

/** Somebody approved nothing, or more than one, and nothing says which they mean. */
function notOne(kind: ApprovedKind): string {
  if (kind === 'sheets')
    return 'ChurnGrid needs one Google sheet, and you chose none or several. Connect it again, and choose one there. An Excel file in Drive has to be saved as a Google sheet first. ChurnGrid kept nothing of this approval, but it stays in your Google account until you remove ChurnGrid there, which ends it for every sheet.';
  const again =
    kind === 'sage'
      ? 'Connect it again, and sign in to Sage as somebody who can open only the company you want.'
      : 'Connect it again, and choose one company there. The ones you chose now stay under “Connected apps” in Xero until you disconnect them.';
  return `ChurnGrid was let into more than one company in ${APPROVED[kind]}, or into none, so it cannot tell which one you mean. ${again}`;
}
/** A renewal that takes too long is given up, and the transaction around it with it. */
const soon = <T>(work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, stop) => {
    timer = setTimeout(() => stop(new BooksError('away')), RENEWING);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};
/** What went wrong while somebody waited, in words for them. */
function said(kind: ApprovedKind, error: unknown): unknown {
  if (!(error instanceof BooksError)) return error;
  const name = APPROVED[kind];
  if (error.problem === 'ended')
    return new Fault('link-not-valid', `${name} no longer accepts this approval. Connect it again.`);
  if (error.problem === 'app')
    return new Fault(
      'not-allowed',
      `${name} did not accept ChurnGrid itself. Tell whoever runs ChurnGrid for you that the client ID or secret may be wrong${kind === 'sheets' ? ', or that the Google Drive API may not be turned on' : ''}.`,
    );
  if (error.problem === 'unclear' || error.problem === 'denied')
    return new Fault(
      'not-allowed',
      `${name} gave an answer that ChurnGrid does not understand. Tell whoever runs ChurnGrid for you.`,
    );
  return new Fault('not-allowed', `${name} cannot be reached at this moment. Try again in a few minutes.`);
}
