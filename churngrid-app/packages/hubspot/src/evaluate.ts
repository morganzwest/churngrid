import {
  Fault,
  HUBSPOT_ANSWERS,
  HUBSPOT_KINDS,
  HUBSPOT_RECORDS,
  type HubSpotRecord,
  type HubSpotScore,
} from '@churngrid/contract';
import { and, desc, eq, inArray, isClosed, isNull, lte, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { goals } from '@churngrid/settings';
import { z } from 'zod';
import { HubSpotApi, HubSpotError } from './api.ts';
import type { HubSpot, HubSpotParts } from './connection.ts';
import { isGenuine, type SignedRequest } from './genuine.ts';

const { hubspotCalls: calls, hubspotConnections: connections, hubspotMaps: maps } = schema;
type Workspace = Required<Tenant>;
type Call = typeof calls.$inferSelect;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** HubSpot does not say how long it waits. After this it is told that the answer comes later (FR-135). */
const PROMPT = 2 * SECOND;
/** So many are scored while HubSpot waits for them, and the worker does the rest. A large workflow slows nobody down. */
const AT_ONCE = 20;
const OF_ONE = 5;
/** Nobody else takes up a call that is being worked on for this long. */
const LEASE = MINUTE;
/** HubSpot has to have heard that it should wait before it is called back, or it does not know what for. */
const HEARD = 5 * SECOND;
/** HubSpot lets a workflow carry on an hour after it was told to wait, so what comes later is of no use. */
const TOO_LATE = 55 * MINUTE;
/** A repeat gets the same answer for this long. HubSpot itself tries for three days (FR-136). */
const KEPT = 4 * 24 * 60 * MINUTE;
const ID = 'hs_object_id';

/**
 * The one place where a record gets its score for HubSpot. It is the same score as everywhere else (FR-80), or a
 * sentence that says why there is none.
 */
export type ScoreOne = (
  tenant: Workspace,
  asked: { goal: string; record: string },
) => Promise<HubSpotScore | { problem: string }>;

const accountId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** The rest of what HubSpot sends is of no use here. */
const Asked = z.object({
  // It becomes part of an address, where dots alone mean something
  callbackId: z.string().max(200).regex(/[^.]/),
  origin: z.object({ portalId: accountId }),
  object: z.object({
    objectId: z.union([z.number().int().nonnegative(), z.string().regex(/^\d{1,20}$/)]).transform(String),
    objectType: z.string().max(100),
  }),
  inputFields: z.object({ question: z.string().max(100) }),
});
const AskedChoices = z.object({
  origin: z.object({ portalId: accountId }),
  objectTypeId: z.string().max(100).optional(),
});
/** By its number, as in the choices of a field, or by its name, as in an action. */
const kindOf = (type = ''): HubSpotRecord | undefined =>
  HUBSPOT_KINDS.find((k) => HUBSPOT_RECORDS[k].type === type || HUBSPOT_RECORDS[k].one.toUpperCase() === type);

const fieldsOf = (s: HubSpotScore) => ({
  churngrid_chance: Math.round(s.chance * 10_000) / 100,
  churngrid_risk: s.band,
  churngrid_main_reason: s.reason ?? '',
  churngrid_value_at_risk: s.value === null ? '' : Math.round(s.value),
  churngrid_model_version: s.version,
  // Answers that were kept before an update may not say
  ...(s.tested === undefined ? {} : { churngrid_model_tested: s.tested ? 'yes' : 'no' }),
  churngrid_score_id: s.id,
});
/** The workflow goes on in every case. Without a score, `churngrid_risk` is empty (FR-137). */
const answerOf = (score: HubSpotScore | null) => ({
  outputFields: score
    ? { ...fieldsOf(score), hs_execution_state: 'SUCCESS' }
    : { churngrid_risk: '', hs_execution_state: 'FAIL_CONTINUE' },
});
const LATER = { outputFields: { hs_execution_state: 'BLOCK', hs_expiration_duration: 'PT1H' } };

const asHubSpot = (place: { org_id: string; workspace_id: string }): Workspace => ({
  orgId: place.org_id,
  workspaceId: place.workspace_id,
  actor: { kind: 'system', id: 'hubspot', route: 'HubSpot', address: null },
});
const of = ({ portalId, callbackId }: Pick<Call, 'portalId' | 'callbackId'>) =>
  and(eq(calls.portalId, portalId), eq(calls.callbackId, callbackId));
const askedAgain = (before: Call, now: Call) => now.at.getTime() !== before.at.getTime();
const isDone = (call: Call) => call.answer !== null || call.problem !== null;
const notUnderstood = () => new Fault('the-form-has-problems', 'The request was not understood.');

export interface CallFailed {
  event: 'hubspot-call-failed';
  org: string;
  error: string;
}
export type Log = (entry: CallFailed) => void;
export interface Evaluation {
  at: Date;
  record: HubSpotRecord | null;
  object: string | null;
  id: string | null;
  goal: string | null;
  answer: HubSpotScore | null;
  problem: string | null;
  missed: Call['missed'];
}

/** Whether a record was erased here (FR-153). Nobody else begins to erase it before the transaction ends. */
export type IsErased = (tx: Tx, tenant: Workspace, asked: { goal: string; record: string }) => Promise<boolean>;

/** The workflow action "Send record for evaluation", from request to answer (FR-131 to FR-137). */
export class Evaluations {
  readonly #o: HubSpotParts;
  readonly #hubspot: HubSpot;
  readonly #score: ScoreOne;
  readonly #isErased: IsErased;
  readonly #api: HubSpotApi | undefined;
  /** The account of each record that is being scored while HubSpot waits. */
  readonly #atWork: number[] = [];
  /** Properties that are being made in HubSpot at this moment. */
  readonly #making = new Map<string, Promise<void>>();
  constructor(o: HubSpotParts, hubspot: HubSpot, score: ScoreOne, isErased: IsErased) {
    this.#o = o;
    this.#hubspot = hubspot;
    this.#score = score;
    this.#isErased = isErased;
    this.#api = o.app && new HubSpotApi(o.outside, o.app);
  }

  /** Whether HubSpot sent this for our app. The path is ours, and the rest of the address is from the settings. */
  genuine(request: Omit<SignedRequest, 'url'> & { path: string }): boolean {
    const { app, address } = this.#o;
    return Boolean(app) && isGenuine({ ...request, url: new URL(request.path, address).href }, app?.secret ?? '');
  }

  /** The question that somebody can choose for a record type in HubSpot's workflow builder. */
  async questions(given: unknown) {
    const { origin, objectTypeId } = AskedChoices.safeParse(given).data ?? {};
    if (!origin) throw notUnderstood();
    const tenant = await this.#holder(origin.portalId);
    const kind = kindOf(objectTypeId);
    const options = tenant
      ? await this.#o.db.withTenant(tenant, async (tx) => {
          const set = await tx.select().from(maps);
          return (await goals(tx))
            .filter((g) => set.some((m) => m.goalId === g.id && (!kind || m.record === kind)))
            .map((g) => ({ label: g.question.name, value: g.id }));
        })
      : [];
    return { options, searchable: false };
  }

  /** What the workflow is told. A repeat is told the same, and nothing is scored twice for it. */
  async evaluate(given: unknown, log: Log): Promise<object> {
    const asked = Asked.safeParse(given).data;
    if (!asked) throw notUnderstood();
    const { callbackId, origin, object, inputFields } = asked;
    const { portalId } = origin;
    const prompt = Date.now() + PROMPT;
    const tenant = await this.#holder(portalId);
    // Nobody is connected to this account any more, and its workflows carry on
    if (!tenant) return answerOf(null);
    const { orgId, workspaceId } = tenant;
    const leave = this.#enter(portalId);
    const kept = this.#o.db.withTenant(tenant, async (tx) => {
      const [made] = await tx
        .insert(calls)
        .values({
          portalId,
          callbackId,
          orgId,
          workspaceId,
          goalId: inputFields.question,
          record: kindOf(object.objectType) ?? null,
          objectId: object.objectId,
          // If this process stops half way, the worker finds it
          runAt: new Date(Date.now() + (leave ? LEASE : HEARD)),
        })
        .onConflictDoNothing()
        .returning();
      return { made, known: made ? undefined : await read(tx, { portalId, callbackId }) };
    });
    const { made, known } = await kept.catch((error) => {
      leave?.();
      throw error;
    });
    if (!made) {
      leave?.();
      // One that another workspace answered, when the account was connected there, is not found here
      if (!known || known.at.getTime() < Date.now() - KEPT)
        throw new Fault('not-allowed', 'This request was answered long ago.');
      if (!isDone(known)) return this.#later(tenant, known);
      // It has its answer now, whether or not HubSpot could be called back
      const heard = { waiting: false, missed: sql`nullif(${calls.missed}, 'answer')` };
      await this.#o.db.withTenant(tenant, (tx) => tx.update(calls).set(heard).where(of(known)));
      return answerOf(known.answer);
    }
    if (leave) {
      const work = this.#work(tenant, made)
        .catch((error) => log(failed(tenant, error)))
        .finally(leave);
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        work,
        new Promise((done) => {
          timer = setTimeout(done, prompt - Date.now());
        }),
      ]);
      clearTimeout(timer);
    }
    return this.#later(tenant, made);
  }

  /** A place among those that are scored at once. Taken before anything is waited for, or a hundred would all find one. */
  #enter(portal: number): (() => void) | undefined {
    const all = this.#atWork;
    if (all.length >= AT_ONCE || all.filter((p) => p === portal).length >= OF_ONE) return undefined;
    all.push(portal);
    return () => void all.splice(all.indexOf(portal), 1);
  }

  /** The answer if it is there by now. If not, HubSpot is told to wait, and the worker calls it back. */
  async #later(tenant: Workspace, call: Call): Promise<object> {
    return this.#o.db.withTenant(tenant, async (tx) => {
      const now = await read(tx, call, true);
      if (now && isDone(now)) return answerOf(now.answer);
      // Whoever is at work on it still has its lease. After that the worker takes it up
      const runAt = sql`greatest(${calls.runAt}, now() + ${HEARD / SECOND} * interval '1 second')`;
      await tx.update(calls).set({ waiting: true, at: sql`now()`, runAt }).where(of(call));
      return LATER;
    });
  }

  /** Finds the record, scores it and keeps what came of it. */
  async #work(tenant: Workspace, call: Call): Promise<Call> {
    const found = await this.#find(tenant, call);
    const outcome = 'problem' in found ? found : await this.#score(tenant, found);
    return this.#o.db.withTenant(tenant, async (tx) => {
      const now = await read(tx, call, true);
      if (!now) throw new Error('A call that is gone');
      // Somebody else was quicker
      if (isDone(now)) return now;
      const connection = await connected(tx, call);
      // It may have been erased while it was being scored, and nothing about it is kept again
      const erased = 'record' in found && (await this.#isErased(tx, tenant, found));
      const recordId = 'record' in found && !erased ? found.record : null;
      const problem = erased ? 'This record was erased in ChurnGrid.' : 'problem' in outcome ? outcome.problem : null;
      const scored = problem || 'problem' in outcome ? null : outcome;
      const saving = Boolean(scored && connection?.save);
      const [kept] = await tx
        .update(calls)
        .set({
          recordId,
          answer: scored,
          problem,
          // It can be the ID itself
          ...(erased ? { objectId: null } : {}),
          saving,
          runAt: now.waiting || saving ? new Date(Date.now() + HEARD) : null,
        })
        .where(of(call))
        .returning();
      if (!kept) throw new Error('A call that is gone');
      if (scored)
        await append(tx, tenant, {
          type: 'score.single',
          text: `One record scored for a HubSpot workflow with version ${scored.version}`,
          goal: call.goalId,
          ref: scored.id,
        });
      return kept;
    });
  }

  /** The question, and the ID that the record has here (FR-132, FR-133). */
  async #find(tenant: Workspace, call: Call): Promise<{ goal: string; record: string } | { problem: string }> {
    const { record: kind, objectId } = call;
    if (!kind || !objectId) return { problem: 'ChurnGrid scores companies, deals, contacts and tickets only.' };
    const [map] = await this.#o.db.withTenant(tenant, (tx) => tx.select().from(maps).where(eq(maps.record, kind)));
    const { many, one } = HUBSPOT_RECORDS[kind];
    if (!map)
      return { problem: `${many} do not answer a question here. Press “Add a record type” above to set them up.` };
    if (map.goalId !== call.goalId)
      return { problem: `${many} answer another question here now. Choose the question again in the workflow.` };
    if (map.property === ID) return { goal: map.goalId, record: objectId };
    const access = await this.#hubspot.access(tenant, call.portalId);
    try {
      const properties = await this.#ready().record(tenant.orgId, access, kind, objectId, [map.property]);
      const id = properties[map.property]?.trim();
      return id
        ? { goal: map.goalId, record: id.slice(0, 200) }
        : {
            problem: `This ${one.toLowerCase()} has no value in ${map.property}. Add one in HubSpot, then send it again.`,
          };
    } catch (error) {
      if (error instanceof HubSpotError && error.problem === 'missing')
        return { problem: `This ${one.toLowerCase()} is not in HubSpot any more.` };
      if (error instanceof HubSpotError && error.problem === 'refused')
        return {
          problem: `HubSpot did not let ChurnGrid read ${map.property}. Press “Change” beside this record type and choose the property again.`,
        };
      throw error;
    }
  }

  /** Finishes what could not be answered at once, and saves answers on their records, over every organisation. */
  async finishDue(log: Log, signal?: AbortSignal): Promise<void> {
    if (!this.#api) return;
    const until = Date.now() + 5 * MINUTE;
    const due = await this.#o.db.withoutTenant((tx) =>
      tx.execute<{ org_id: string; workspace_id: string }>(sql`select * from churngrid.hubspot_calls_due()`),
    );
    // Five of each workspace, and then the next run looks again. So a large workflow of one leaves room for the others,
    // and stays within what HubSpot lets an app ask in one account
    const next = async () => {
      for (let place = due.shift(); place && !signal?.aborted && Date.now() < until; place = due.shift()) {
        const tenant = asHubSpot(place);
        const claimed = await this.#claim(tenant);
        await Promise.all(
          claimed.map((call) => this.#finish(tenant, call, log).catch((error) => log(failed(tenant, error)))),
        );
      }
    };
    await Promise.all(Array.from({ length: 5 }, next));
  }

  /** What HubSpot waits for comes before what is only to be saved. */
  async #claim(tenant: Workspace): Promise<Call[]> {
    return this.#o.db.withTenant(tenant, async (tx) => {
      const found = await tx
        .select({ id: calls.callbackId })
        .from(calls)
        .where(lte(calls.runAt, sql`now()`))
        .orderBy(desc(calls.waiting), calls.runAt)
        .limit(5)
        .for('update', { skipLocked: true });
      if (!found.length) return [];
      const ids = found.map((c) => c.id);
      const runAt = new Date(Date.now() + LEASE);
      return tx.update(calls).set({ runAt }).where(inArray(calls.callbackId, ids)).returning();
    });
  }

  async #finish(tenant: Workspace, claimed: Call, log: Log): Promise<void> {
    const settle = (change: { [K in 'waiting' | 'saving' | 'missed' | 'runAt']?: Call[K] | ReturnType<typeof sql> }) =>
      this.#o.db.withTenant(tenant, (tx) => tx.update(calls).set(change).where(of(claimed)));
    const connection = await this.#o.db.withTenant(tenant, (tx) => connected(tx, claimed));
    if (!connection) return this.#giveUp(tenant, claimed, 'HubSpot was disconnected before there was an answer.');
    // One that HubSpot never heard of is still worth an answer, because HubSpot asks again for days
    if ((claimed.waiting || isDone(claimed)) && claimed.at.getTime() < Date.now() - TOO_LATE)
      return this.#giveUp(
        tenant,
        claimed,
        'There was no answer within an hour, so the workflow carried on. Send the record again from HubSpot.',
      );
    const call = isDone(claimed) ? claimed : await this.#work(tenant, claimed);
    // HubSpot asked again meanwhile, and has yet to hear that it should wait
    if (call.waiting && askedAgain(claimed, call)) return;
    const access = await this.#hubspot.access(tenant, call.portalId);
    const once = async (field: 'waiting' | 'saving', missed: 'answer' | 'save', work: Promise<void>) => {
      const refused = await work.then(
        () => false,
        (error) => {
          const { problem } = error instanceof HubSpotError ? error : {};
          if (problem === 'there') return false;
          // The step has ended already, or somebody deleted the record. That is no trouble that anybody can end
          if (problem === 'missing') return field === 'waiting';
          // What HubSpot refuses once, it refuses again
          if (problem !== 'refused') throw error;
          log(failed(tenant, error));
          return true;
        },
      );
      // That the workflow got nothing matters more
      await settle({ [field]: false, ...(refused && { missed: sql`least(${calls.missed}, ${missed})` }) });
    };
    // Each is tried, whatever happens to the other
    const done = await Promise.allSettled([
      call.waiting &&
        once('waiting', 'answer', this.#ready().complete(tenant.orgId, access, call.callbackId, answerOf(call.answer))),
      connection.save && call.saving && once('saving', 'save', this.#save(tenant, access, call)),
    ]);
    for (const one of done) if (one.status === 'rejected') throw one.reason;
    await settle({ saving: false, runAt: null });
  }

  /** Unless HubSpot has asked again by now. Then it is looked at once more. */
  async #giveUp(tenant: Workspace, claimed: Call, problem: string): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const now = await read(tx, claimed, true);
      if (!now || askedAgain(claimed, now)) return;
      const missed = now.waiting ? 'answer' : now.saving ? 'save' : now.missed;
      const outcome = isDone(now) ? { missed } : { problem };
      await tx
        .update(calls)
        .set({ ...outcome, waiting: false, saving: false, runAt: null })
        .where(of(now));
    });
  }

  /** Only the properties that ChurnGrid has made itself. They are made when HubSpot says that it has none (FR-134). */
  async #save(tenant: Workspace, access: string, { record: kind, objectId: id, answer }: Call): Promise<void> {
    if (!kind || !id || !answer) return;
    const api = this.#ready();
    const fields = fieldsOf(answer);
    const save = () => api.save(tenant.orgId, access, kind, id, fields);
    await save().catch(async (error) => {
      if (!(error instanceof HubSpotError && error.problem === 'refused')) throw error;
      // Several find this out at the same moment, and one of them makes the properties
      const key = `${tenant.workspaceId} ${kind}`;
      const making =
        this.#making.get(key) ??
        api.makeProperties(tenant.orgId, access, kind, HUBSPOT_ANSWERS).finally(() => this.#making.delete(key));
      this.#making.set(key, making);
      await making;
      await save();
    });
  }

  async recent(tenant: Workspace): Promise<Evaluation[]> {
    const rows = await this.#o.db.withTenant(tenant, (tx) =>
      tx.select().from(calls).where(sql`${calls.objectId} is not null`).orderBy(desc(calls.at)).limit(10),
    );
    return rows.map((c) => ({
      at: c.at,
      record: c.record,
      object: c.objectId,
      id: c.recordId,
      goal: c.goalId,
      answer: c.answer,
      problem: c.problem,
      missed: c.missed,
    }));
  }

  /** The rest of a call is forgotten after four days. */
  tidy(): Promise<void> {
    return this.#o.db.withoutTenant(async (tx) => void (await tx.execute(sql`select churngrid.hubspot_calls_tidy()`)));
  }

  /** The account in a genuine request decides the workspace, and nothing else in it can (FR-132). */
  async #holder(portalId: number): Promise<Workspace | undefined> {
    const [place] = await this.#o.db.withoutTenant((tx) =>
      tx.execute<{ org_id: string; workspace_id: string }>(sql`select * from churngrid.hubspot_holder(${portalId})`),
    );
    const tenant = place && asHubSpot(place);
    // One that is being deleted answers as if nobody was connected, so that workflows carry on (FR-157)
    return tenant && !(await this.#o.db.withTenant(tenant, isClosed)) ? tenant : undefined;
  }
  #ready(): HubSpotApi {
    if (!this.#api) throw new Error('No app at HubSpot');
    return this.#api;
  }
}

async function read(tx: Tx, call: Pick<Call, 'portalId' | 'callbackId'>, lock = false): Promise<Call | undefined> {
  const asked = tx.select().from(calls).where(of(call));
  const [found] = await (lock ? asked.for('update') : asked);
  return found;
}
/** Of the account that a call came from. Another one may be connected by now, and must not get what belongs to this one. */
async function connected(tx: Tx, { portalId }: Pick<Call, 'portalId'>) {
  const [found] = await tx
    .select()
    .from(connections)
    .where(and(isNull(connections.endedAt), eq(connections.portalId, portalId)));
  return found;
}
const failed = (tenant: Workspace, error: unknown): CallFailed => ({
  event: 'hubspot-call-failed',
  org: tenant.orgId,
  error: error instanceof HubSpotError ? error.message : (error as Error).name,
});
