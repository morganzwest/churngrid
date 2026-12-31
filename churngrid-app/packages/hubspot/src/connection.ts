import { createHash, randomBytes } from 'node:crypto';
import { Fault, HUBSPOT_RECORDS, type HubSpotRecord } from '@churngrid/contract';
import { and, type Db, eq, gt, isNull, lt, lte, or, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import type { Outside } from '@churngrid/egress';
import { append } from '@churngrid/ledger';
import { mapsOf } from '@churngrid/settings';
import type { Vault } from '@churngrid/vault';
import { type App, HubSpotApi, HubSpotError, type HubSpotProblem, type Tokens } from './api.ts';

const { hubspotConnections: connections, hubspotMaps: maps, hubspotTrips: trips, modelVersions } = schema;
type Workspace = Required<Tenant>;
type Connection = typeof connections.$inferSelect;
const MINUTE = 60_000;
/** How long somebody may take to approve the app at HubSpot. */
const TRIP = 30 * MINUTE;
/** A new access token is asked for this long before the old one ends, so there are some tries if HubSpot is away. */
const EARLY = 10 * MINUTE;
/** Long enough to be worth it, and short enough for the worker's own watch over its schedules. */
const LONGEST = 5 * MINUTE;
/** A copy of a source may take 25 minutes, and an access token lasts for 30. */
const LENT = 26 * MINUTE;
/** An access token that ends sooner than this is not used for anything new. */
const SPARE = MINUTE / 2;

export interface HubSpotParts {
  db: Db;
  vault: Vault;
  outside: Outside;
  /** Where people open ChurnGrid. */
  address: string;
  /** Nothing can be connected without one. */
  app?: App | undefined;
  /** Where somebody approves the app. Only a stand-in is anywhere else. */
  approval?: string;
}
export interface HubSpotPage {
  /** Whether this installation has an app at HubSpot. */
  app: boolean;
  connection: {
    account: string;
    portal: number;
    person: string;
    at: Date;
    /** `waiting`: HubSpot has not given a new access token yet. `ended`: it no longer knows us. */
    state: 'working' | 'waiting' | 'ended';
    /** Whether scores are saved on the records in HubSpot too. */
    save: boolean;
  } | null;
  maps: { record: HubSpotRecord; goal: string; property: string }[];
  /** With the column that holds a record's ID here, once a data map says so, and the version that is live. */
  goals: { id: string; name: string; column: string | null; live: number | null }[];
}

interface Place extends Record<string, unknown> {
  org_id: string;
  workspace_id: string;
}
const asWorker = (place: Place): Workspace => ({
  orgId: place.org_id,
  workspaceId: place.workspace_id,
  actor: { kind: 'system', id: 'worker', route: 'Schedule', address: null },
});
interface NotRenewed {
  event: 'hubspot-not-renewed';
  org: string;
  error: string;
}

const hashOf = (secret: string) => createHash('sha256').update(secret).digest();
const REFUSED = 'HubSpot refused this. Try again, and tell whoever runs ChurnGrid for you if it goes on.';
const WORDS: Record<HubSpotProblem, string> = {
  ended: 'HubSpot no longer knows this connection. Connect it again.',
  denied:
    'HubSpot did not allow this. The app may have been removed there, or what it can do was changed. Disconnect HubSpot here, and connect it again.',
  busy: 'HubSpot is taking no more calls at this moment. Try again in a minute.',
  away: 'HubSpot cannot be reached at this moment. Try again in a few minutes.',
  missing: REFUSED,
  there: REFUSED,
  refused: REFUSED,
};
/** What went wrong at HubSpot, in words for whoever asked. */
const said = (error: unknown) =>
  error instanceof HubSpotError ? new Fault('not-allowed', WORDS[error.problem]) : error;
const unlessDenied = (error: unknown) => {
  if (error instanceof HubSpotError && error.problem === 'denied') return false;
  throw error;
};
const connectedAlready = () => new Fault('not-allowed', 'HubSpot is connected already. Disconnect it first.');
const connectedElsewhere = () =>
  new Fault(
    'not-allowed',
    'This HubSpot account is connected to another workspace, perhaps in another organisation. Disconnect it there first, or choose another account.',
  );
const notConnected = () => new Fault('not-allowed', 'HubSpot is not connected. Connect it first.');

/** A workspace's connection to HubSpot (FR-130, FR-133, FR-138). */
export class HubSpot {
  readonly #o: HubSpotParts;
  readonly #api: HubSpotApi | undefined;
  constructor(o: HubSpotParts) {
    this.#o = o;
    this.#api = o.app && new HubSpotApi(o.outside, o.app);
  }

  async read(tenant: Workspace): Promise<HubSpotPage> {
    return this.#o.db.withTenant(tenant, async (tx) => {
      const [row] = await tx.select().from(connections);
      const all = await tx.select().from(maps);
      const live = await tx
        .select({ goalId: modelVersions.goalId, number: modelVersions.number })
        .from(modelVersions)
        .where(eq(modelVersions.stage, 'live'));
      const goals = (await mapsOf(tx)).map(({ goal, saved }) => ({
        id: goal.id,
        name: goal.question.name,
        column: saved?.id ?? null,
        live: live.find((v) => v.goalId === goal.id)?.number ?? null,
      }));
      return {
        app: Boolean(this.#o.app),
        connection: row
          ? {
              account: row.account,
              portal: row.portalId,
              person: row.person,
              at: row.connectedAt,
              state: row.endedAt ? 'ended' : row.accessUntil > new Date() ? 'working' : 'waiting',
              save: row.save,
            }
          : null,
        maps: all.map(({ record, goalId, property }) => ({ record, goal: goalId, property })),
        goals,
      };
    });
  }

  /** The address at HubSpot where the app is approved. What comes back fits only this person and this workspace. */
  async begin(tenant: Workspace): Promise<{ address: string }> {
    const { app } = this.#ready();
    const { orgId, workspaceId, actor } = tenant;
    const secret = randomBytes(32).toString('base64url');
    await this.#o.db.withTenant(tenant, async (tx) => {
      if (await open(tx)) throw connectedAlready();
      // Nobody is on two trips at once, and nobody who left comes back for an old one
      await tx.delete(trips).where(or(eq(trips.person, actor.id), lt(trips.createdAt, new Date(Date.now() - TRIP))));
      await tx.insert(trips).values({ hash: hashOf(secret), orgId, workspaceId, person: actor.id });
    });
    const at = this.#o.approval ?? 'https://app.hubspot.com/oauth/authorize';
    // HubSpot knows one address to come back to, for everybody. The page there finds the workspace in this
    return { address: HubSpotApi.approval(app, at, this.#back, [orgId, workspaceId, secret].join('.')) };
  }

  /** Somebody is back with a code. It is worth nothing to anybody else, or in another workspace, or a second time. */
  async finish(tenant: Workspace, { code, state }: { code: string; state: string }): Promise<{ account: string }> {
    const { api } = this.#ready();
    const { orgId, workspaceId, actor } = tenant;
    const [org, workspace, secret = ''] = state.split('.');
    const { trip, taken } = await this.#o.db.withTenant(tenant, async (tx) => {
      const [found] = await tx
        .delete(trips)
        .where(
          and(
            eq(trips.hash, hashOf(secret)),
            eq(trips.person, actor.id),
            gt(trips.createdAt, new Date(Date.now() - TRIP)),
          ),
        )
        .returning();
      return { trip: found, taken: await open(tx) };
    });
    if (!trip || org !== orgId || workspace !== workspaceId)
      throw new Fault('link-not-valid', 'This approval has run out or was used already. Connect HubSpot again.');
    // Before HubSpot hears of the code, because that could end the tokens that are here
    if (taken) throw connectedAlready();
    const tokens = await api.exchange(orgId, code, this.#back).catch((error) => {
      if (error instanceof HubSpotError && error.problem === 'ended')
        throw new Fault('link-not-valid', 'HubSpot no longer accepts this approval. Connect HubSpot again.');
      if (error instanceof HubSpotError && error.problem === 'denied')
        throw new Fault(
          'not-allowed',
          'HubSpot did not accept ChurnGrid itself. Tell whoever runs ChurnGrid for you that the client ID or secret may be wrong.',
        );
      throw said(error);
    });
    // First of all, because these may be the only tokens that still work
    const holder = await this.#handOver(api, tokens);
    if (holder) throw holder.workspaceId === workspaceId ? connectedAlready() : connectedElsewhere();
    const named = await api.account(orgId, tokens.access_token).catch((error) => {
      if (error instanceof HubSpotError) return undefined;
      throw error;
    });
    const portalId = tokens.hub_id;
    const account = named?.portalName?.trim().slice(0, 200) || 'HubSpot account';
    const connected = this.#o.db.withTenant(tenant, async (tx) => {
      // One that has ended makes room
      await tx.delete(connections).where(sql`${connections.endedAt} is not null`);
      const sealed = await this.#sealed(tx, tenant, tokens);
      const [made] = await tx
        .insert(connections)
        .values({ orgId, workspaceId, portalId, account, person: actor.id, ...sealed })
        .onConflictDoNothing()
        .returning();
      if (!made) throw (await open(tx)) ? connectedAlready() : connectedElsewhere();
      await append(tx, tenant, { type: 'hubspot.changed', text: 'HubSpot connected', ref: String(portalId) });
    });
    await connected.catch(async (error) => {
      // Somebody else was quicker. If they took another account, this one is of no use to anybody
      if (error instanceof Fault && !(await this.#handOver(api, tokens)))
        await api.uninstall(orgId, tokens.access_token).catch(() => {});
      throw error;
    });
    return { account };
  }

  /**
   * An approval may end the refresh token from the one before. So when an account is connected already, whoever has it
   * gets the new tokens, or a refused try would end a connection that works. Gives who has it, if anybody.
   */
  async #handOver(api: HubSpotApi, tokens: Tokens): Promise<Workspace | undefined> {
    const portalId = tokens.hub_id;
    const [holder] = await this.#o.db.withoutTenant((tx) =>
      tx.execute<Place>(sql`select * from churngrid.hubspot_holder(${portalId})`),
    );
    if (!holder) return undefined;
    const tenant = asWorker(holder);
    // Of two approvals at the same moment, the older one no longer renews, and must not take the place of the newer
    const newest = await api.renew(tenant.orgId, tokens.refresh_token).catch((error) => {
      if (error instanceof HubSpotError) return error.problem === 'ended' ? undefined : tokens;
      throw error;
    });
    if (!newest) return tenant;
    await this.#o.db.withTenant(tenant, async (tx) => {
      const [row] = await tx.select().from(connections).where(eq(connections.portalId, portalId)).for('update');
      if (row && !row.endedAt) await this.#replace(tx, tenant, row, newest);
    });
    return tenant;
  }

  /**
   * Forgets the tokens at once, and then takes the app out of the HubSpot account. False if HubSpot did not answer, so
   * somebody has to remove it there.
   */
  async disconnect(tenant: Workspace): Promise<{ removed: boolean }> {
    const { db, vault } = this.#o;
    const had = await db.withTenant(tenant, async (tx) => {
      const [row] = await tx.delete(connections).returning();
      if (!row) return undefined;
      const tokens = row.accessToken && row.refreshToken ? [row.accessToken, row.refreshToken] : [];
      // Tokens that cannot be opened any more are forgotten all the same
      const [access, refresh] = await Promise.all(
        tokens.map((id) => vault.open(tx, tenant, 'hubspot.token', id).catch(() => undefined)),
      );
      for (const id of tokens) await vault.discard(tx, id);
      const text = row.endedAt
        ? 'HubSpot connection forgotten after it had ended'
        : 'HubSpot disconnected, tokens deleted';
      await append(tx, tenant, { type: 'hubspot.changed', text, ref: String(row.portalId) });
      return { tokens, access, refresh, fresh: row.accessUntil.getTime() > Date.now() + SPARE };
    });
    if (!had?.tokens.length) return { removed: true };
    const { access, refresh, fresh } = had;
    if (!access || !refresh) return { removed: false };
    const { orgId } = tenant;
    try {
      const { api } = this.#ready();
      const removed = fresh && (await api.uninstall(orgId, access).then(() => true, unlessDenied));
      // Only a new token tells whether somebody has removed the app there
      if (!removed) await api.uninstall(orgId, (await api.renew(orgId, refresh)).access_token);
      return { removed: true };
    } catch (error) {
      if (error instanceof HubSpotError) return { removed: error.problem === 'ended' };
      if (error instanceof Fault) return { removed: false };
      throw error;
    }
  }

  /** What a kind of record has over there that could hold an ID. */
  async properties(tenant: Workspace, record: HubSpotRecord): Promise<{ name: string; label: string }[]> {
    const { api } = this.#ready();
    const access = await this.access(tenant);
    try {
      return (await api.properties(tenant.orgId, access, record))
        .filter((p) => !p.hidden && (p.type === 'string' || p.type === 'number'))
        .map(({ name, label }) => ({ name, label }))
        .sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));
    } catch (error) {
      // The worker then finds out within a minute whether the app was removed
      if (error instanceof HubSpotError && error.problem === 'denied')
        await this.#o.db.withTenant(tenant, (tx) =>
          tx
            .update(connections)
            .set({ renewAt: sql`now()` })
            // Unless it is being renewed at this moment
            .where(gt(connections.renewAt, new Date(Date.now() + MINUTE))),
        );
      throw said(error);
    }
  }

  async setMap(tenant: Workspace, form: { record: HubSpotRecord; goal: string; property: string }): Promise<void> {
    const { record, goal, property } = form;
    const { orgId, workspaceId } = tenant;
    const words = HUBSPOT_RECORDS[record].many;
    const wrong = (field: string, message: string) =>
      new Fault('the-form-has-problems', 'Some of this needs changing.', { errors: [{ field, message }] });
    if (!property) throw wrong('property', 'Choose a property.');
    if (!(await this.properties(tenant, record)).some((p) => p.name === property))
      throw wrong('property', `${words} in HubSpot have no such property. Choose another.`);
    await this.#o.db.withTenant(tenant, async (tx) => {
      const [known] = await tx.select().from(schema.goals).where(eq(schema.goals.id, goal));
      if (!known) throw wrong('goal', 'Choose a question.');
      const [was] = await tx.select().from(maps).where(eq(maps.record, record));
      await tx
        .insert(maps)
        .values({ orgId, workspaceId, record, goalId: goal, property })
        .onConflictDoUpdate({
          target: [maps.orgId, maps.workspaceId, maps.record],
          set: { goalId: goal, property },
        });
      const text = `${words} in HubSpot answer a question, found by ${property}`;
      const detail = { record, property, ...(was && { before: { goal: was.goalId, property: was.property } }) };
      await append(tx, tenant, { type: 'hubspot.changed', text, goal, detail });
    });
  }

  async dropMap(tenant: Workspace, record: HubSpotRecord): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const [row] = await tx.delete(maps).where(eq(maps.record, record)).returning();
      const text = `${HUBSPOT_RECORDS[record].many} in HubSpot no longer answer a question`;
      if (row) await append(tx, tenant, { type: 'hubspot.changed', text, goal: row.goalId, detail: { record } });
    });
  }

  async setSave(tenant: Workspace, save: boolean): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const [row] = await tx.update(connections).set({ save }).where(isNull(connections.endedAt)).returning();
      if (!row) throw notConnected();
      const text = `Saving scores on records in HubSpot turned ${save ? 'on' : 'off'}`;
      await append(tx, tenant, { type: 'hubspot.changed', text, ref: String(row.portalId) });
    });
  }

  /** Whether this installation has an app at HubSpot. */
  get ready(): boolean {
    return this.#api !== undefined;
  }

  /** What opens the account at this moment. The worker keeps it new, so nobody has to wait for that. */
  async access(tenant: Workspace, portal?: number): Promise<string> {
    return this.#o.db.withTenant(tenant, async (tx) => {
      const row = await open(tx);
      if (!row?.accessToken || (portal && row.portalId !== portal)) throw notConnected();
      if (row.accessUntil.getTime() < Date.now() + SPARE) throw said(new HubSpotError('away'));
      return this.#o.vault.open(tx, tenant, 'hubspot.token', row.accessToken);
    });
  }

  /** The account that is connected now. */
  async account(tenant: Workspace): Promise<{ account: string; portal: number } | null> {
    const row = await this.#o.db.withTenant(tenant, open);
    return row ? { account: row.account, portal: row.portalId } : null;
  }

  /** What opens this account for as long as a copy of a source may take. */
  async lend(tenant: Workspace, portal: number): Promise<{ access: string } | { failed: 'not-connected' | 'busy' }> {
    const read = () => this.#o.db.withTenant(tenant, open);
    const patience = Date.now() + MINUTE / 2;
    let row = await read();
    const before = row?.accessUntil.getTime() ?? 0;
    // A new one is taken as it is, however long it lasts
    while (this.#api && row?.portalId === portal && before < Date.now() + LENT) {
      // Whoever wants the copy has not decided anything about the connection
      const asked = await this.#renew(asWorker({ org_id: tenant.orgId, workspace_id: tenant.workspaceId }), row);
      row = await read();
      if (row?.accessUntil.getTime() !== before) break;
      // HubSpot gave none, or somebody else is asking at this moment
      if (asked || Date.now() > patience) return { failed: 'busy' };
      await new Promise((done) => setTimeout(done, 500));
    }
    return this.#o.db.withTenant(tenant, async (tx) => {
      // Nobody replaces the token between finding it and opening it
      const [now] = await tx.select().from(connections).where(isNull(connections.endedAt)).for('share');
      if (!now?.accessToken || now.portalId !== portal) return { failed: 'not-connected' };
      return { access: await this.#o.vault.open(tx, tenant, 'hubspot.token', now.accessToken) };
    });
  }

  /** Renews every access token that is due, over every organisation. An app that was removed is noticed here (FR-138). */
  async renewDue(log: (entry: NotRenewed) => void, signal?: AbortSignal): Promise<void> {
    if (!this.#api) return;
    const until = Date.now() + LONGEST;
    const due = await this.#o.db.withoutTenant((tx) => tx.execute<Place>(sql`select * from churngrid.hubspot_due()`));
    const next = async () => {
      for (let one = due.shift(); one && !signal?.aborted && Date.now() < until; one = due.shift()) {
        const tenant = asWorker(one);
        // What is wrong with one connection must not hold up the others
        await this.#renew(tenant).catch((error) =>
          log({ event: 'hubspot-not-renewed', org: tenant.orgId, error: (error as Error).name }),
        );
      }
    };
    await Promise.all(Array.from({ length: 10 }, next));
  }

  /** Whether it was this one that asked. With `early`, a token as it was found there is renewed before it is due. */
  async #renew(tenant: Workspace, early?: Connection): Promise<boolean> {
    const { db, vault } = this.#o;
    const { api } = this.#ready();
    // Any other time is a claim: somebody is asking at this moment, or HubSpot gave nothing a moment ago
    const free = early && early.renewAt.getTime() === early.accessUntil.getTime() - EARLY ? early.renewAt : undefined;
    // Nobody else asks with the same token meanwhile, and whatever goes wrong, the next try is a minute away
    const [due] = await db.withTenant(tenant, (tx) =>
      tx
        .update(connections)
        .set({ renewAt: new Date(Date.now() + MINUTE) })
        .where(
          and(
            isNull(connections.endedAt),
            or(
              lte(connections.renewAt, sql`now()`),
              // Of several that found it like this, the first one changes it
              free && eq(connections.renewAt, free),
            ),
          ),
        )
        .returning(),
    );
    if (!due?.refreshToken) return false;
    const old = due.refreshToken;
    const token = await db.withTenant(tenant, (tx) => vault.open(tx, tenant, 'hubspot.token', old));
    const answer = await api.renew(tenant.orgId, token).catch((error) => {
      if (error instanceof HubSpotError) return error.problem;
      throw error;
    });
    await db.withTenant(tenant, async (tx) => {
      // Unless somebody has disconnected or connected again meanwhile
      const [row] = await tx.select().from(connections).where(eq(connections.refreshToken, old)).for('update');
      if (!row) return;
      if (typeof answer !== 'string') await this.#replace(tx, tenant, row, answer);
      else if (answer === 'ended') {
        await tx.update(connections).set({ accessToken: null, refreshToken: null, endedAt: new Date() });
        await this.#discard(tx, row);
        const text = 'HubSpot connection ended, because HubSpot no longer accepts it. Tokens deleted';
        await append(tx, tenant, { type: 'hubspot.changed', text, ref: String(row.portalId) });
      } else if (row.accessUntil < new Date())
        await tx.update(connections).set({ renewAt: new Date(Date.now() + 5 * MINUTE) });
    });
    return true;
  }

  async #replace(tx: Tx, tenant: Workspace, row: Connection, tokens: Tokens): Promise<void> {
    await tx.update(connections).set(await this.#sealed(tx, tenant, tokens));
    await this.#discard(tx, row);
  }
  async #discard(tx: Tx, { accessToken, refreshToken }: Connection): Promise<void> {
    for (const id of [accessToken, refreshToken]) if (id) await this.#o.vault.discard(tx, id);
  }
  async #sealed(tx: Tx, tenant: Workspace, tokens: Tokens) {
    const seal = (token: string) => this.#o.vault.seal(tx, tenant, 'hubspot.token', token);
    const lasts = tokens.expires_in * 1000;
    const now = Date.now();
    return {
      accessToken: await seal(tokens.access_token),
      refreshToken: await seal(tokens.refresh_token),
      accessUntil: new Date(now + lasts),
      renewAt: new Date(now + Math.max(lasts - EARLY, MINUTE)),
    };
  }
  get #back() {
    return new URL('/hubspot/connected', this.#o.address).href;
  }
  #ready() {
    const { app } = this.#o;
    if (!app || !this.#api) throw new Fault('not-allowed', 'This installation of ChurnGrid has no HubSpot app yet.');
    return { app, api: this.#api };
  }
}

/** The connection of this workspace, unless there is none or it has ended. */
async function open(tx: Tx): Promise<Connection | undefined> {
  const [row] = await tx.select().from(connections).where(isNull(connections.endedAt));
  return row;
}
