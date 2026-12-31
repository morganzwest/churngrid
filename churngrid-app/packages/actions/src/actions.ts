import {
  type ActionKind,
  type ActionOutcome,
  type ActionStatus,
  actionName,
  aOf,
  type Bands,
  can,
  Fault,
  newId,
  ROLES,
} from '@churngrid/contract';
import {
  and,
  asc,
  type Db,
  desc,
  eq,
  inArray,
  lt,
  ne,
  schema,
  sql,
  type Tenant,
  type Tx,
  versionTested,
} from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { dayOf } from '@churngrid/recipes';
import { type Goal, goal, live } from '@churngrid/settings';
import { ownerFor } from './rules.ts';

const { actions, memberships, modelVersions, runs, scores } = schema;
type Workspace = Required<Tenant>;
const PAGE = 15;
/** More than anybody can follow up. */
const OPEN = 5_000;

export interface ActionRow {
  id: string;
  record: string;
  /** What the record is called, by its newest score. */
  name: string;
  kind: ActionKind;
  note: string;
  /** Who does it. */
  person: string;
  due: string;
  overdue: boolean;
  status: ActionStatus;
  outcome: ActionOutcome | null;
  doneOn: string | null;
  /** How often it was changed, to be sent back with the next change. */
  changes: number;
  /** By the score that it was made for. The version may be gone. */
  chance: number;
  version: number | null;
  /** False when nobody could test that version (FR-183). */
  tested: boolean;
}
export const SHOWN = ['open', 'done', 'all'] as const;
export interface ActionsPage {
  goal: Goal;
  bands: Bands;
  /** Somebody was scored, so an action can be made. */
  scored: boolean;
  actions: ActionRow[];
  found: number;
  size: number;
  /** Under each heading, of those that were asked for. */
  counts: { open: number; done: number };
  /** Over everything, whoever does it. */
  all: { open: number; overdue: number; stayed: number; left: number };
  /** Everybody who can be asked to do one. */
  people: string[];
}
/** An action as somebody saw it. */
export interface Seen {
  action: string;
  changes: number;
}
interface Plan {
  kind: ActionKind;
  owner: string;
  due: string;
  note: string;
}
/** With no owner, each goes to the account manager of its record. */
export type NewActions = Omit<Plan, 'owner'> & { goal: string; records: string[]; owner: string | null };

/** What somebody does about a score, and what came of it (FR-93, FR-94). */
export class Actions {
  readonly #db: Db;
  constructor(o: { db: Db }) {
    this.#db = o.db;
  }

  async list(
    tenant: Workspace,
    wanted: {
      goal: string;
      show: (typeof SHOWN)[number];
      mine: boolean;
      record?: string | undefined;
      page: number;
    },
  ): Promise<ActionsPage> {
    return this.#db.withTenant(tenant, async (tx) => {
      const asked = await goal(tx, wanted.goal);
      const bands = await live(tx, asked.id, 'bands');
      if (!bands) throw new Error('A question without bands');
      const today = dayOf(new Date());
      const here = eq(actions.goalId, asked.id);
      const some = and(
        here,
        wanted.mine ? eq(actions.owner, tenant.actor.id) : undefined,
        wanted.record === undefined ? undefined : eq(actions.recordId, wanted.record),
      );
      const isOpen = ne(actions.status, 'done');
      const isDone = eq(actions.status, 'done');
      const where = and(some, wanted.show === 'open' ? isOpen : wanted.show === 'done' ? isDone : undefined);
      const rows = await tx
        .select({
          action: actions,
          version: modelVersions.number,
          tested: versionTested,
          name: sql<string | null>`(select s.name from ${scores} s
            where s.goal_id = ${actions.goalId} and s.record_id = ${actions.recordId} order by s.at desc limit 1)`,
        })
        .from(actions)
        .leftJoin(modelVersions, eq(modelVersions.id, actions.versionId))
        .where(where)
        // What is open comes with the most urgent first, and what is done with the newest first
        .orderBy(
          sql`${actions.status} = 'done'`,
          sql`case when ${actions.status} <> 'done' then ${actions.due} end`,
          desc(actions.doneOn),
          asc(actions.id),
        )
        .limit(PAGE)
        .offset(wanted.page * PAGE);
      const outcome = (is: ActionOutcome) => tx.$count(actions, and(here, eq(actions.outcome, is)));
      const [scored] = await tx.select({ id: runs.id }).from(runs).where(eq(runs.goalId, asked.id)).limit(1);
      return {
        goal: asked,
        bands: bands.body,
        scored: Boolean(scored),
        actions: rows.map(({ action: a, version, tested, name }) => ({
          id: a.id,
          record: a.recordId,
          name: name ?? a.recordId,
          kind: a.kind,
          note: a.note,
          person: a.owner,
          due: a.due,
          overdue: a.status !== 'done' && a.due < today,
          status: a.status,
          outcome: a.outcome,
          doneOn: a.doneOn,
          changes: a.changes,
          chance: a.chance,
          version,
          tested,
        })),
        found: await tx.$count(actions, where),
        size: PAGE,
        counts: {
          open: await tx.$count(actions, and(some, isOpen)),
          done: await tx.$count(actions, and(some, isDone)),
        },
        all: {
          open: await tx.$count(actions, and(here, isOpen)),
          overdue: await tx.$count(actions, and(here, isOpen, lt(actions.due, today))),
          stayed: await outcome('stayed'),
          left: await outcome('left'),
        },
        people: await workers(tx),
      };
    });
  }

  /**
   * One for each record, which remembers the newest score. A record that has the same action open already gets no second
   * one. `names` are of the people who can be asked, to find the account managers among them.
   */
  async create(tenant: Workspace, form: NewActions, names: Record<string, string>) {
    return this.#db.withTenant(tenant, async (tx) => {
      const { id: goalId, question } = await goal(tx, form.goal);
      const people = await workers(tx);
      if (form.owner !== null) mustWork(form.owner, people);
      if (form.due < dayOf(new Date())) throw wrong('due', 'Choose today or later.');
      const records = [...new Set(form.records)];
      const found = await tx
        .selectDistinctOn([scores.recordId], {
          record: scores.recordId,
          chance: scores.chance,
          version: runs.versionId,
          manager: scores.owner,
        })
        .from(scores)
        .innerJoin(runs, eq(runs.id, scores.runId))
        .where(and(eq(scores.goalId, goalId), inArray(scores.recordId, records)))
        .orderBy(scores.recordId, desc(scores.at));
      if (found.length < records.length) throw wrong('records', `Choose ${aOf(question.noun)} that has a score.`);
      if ((await tx.$count(actions, and(eq(actions.goalId, goalId), ne(actions.status, 'done')))) + found.length > OPEN)
        throw new Fault(
          'not-allowed',
          `At most ${OPEN.toLocaleString('en-GB')} actions can be open. Finish some first.`,
        );
      const known = people.map((id) => ({ id, name: names[id] ?? '' }));
      const made = found.map((f) => {
        const theirs = form.owner ?? ownerFor(f.manager, known);
        return {
          id: newId('action'),
          orgId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          goalId,
          recordId: f.record,
          kind: form.kind,
          note: form.note,
          owner: theirs ?? tenant.actor.id,
          unmatched: theirs === null,
          due: form.due,
          chance: f.chance,
          versionId: f.version,
          person: tenant.actor.id,
        };
      });
      const added = await tx
        .insert(actions)
        .values(made.map(({ unmatched: _, ...row }) => row))
        .onConflictDoNothing()
        .returning({ id: actions.id });
      const ids = new Set(added.map((a) => a.id));
      const [first] = added;
      if (first)
        await append(tx, tenant, {
          type: 'action.created',
          text:
            added.length === 1
              ? `Action created: ${actionName(form.kind, question.noun)}`
              : `${added.length} actions created: ${actionName(form.kind, question.noun)}`,
          goal: goalId,
          ref: added.length === 1 ? first.id : null,
          detail: added.length === 1 ? null : { actions: [...ids] },
        });
      return {
        created: added.length,
        already: made.length - added.length,
        /** Went to whoever asked, because the data names nobody in the organisation. */
        yours: made.filter((m) => m.unmatched && ids.has(m.id)).length,
      };
    });
  }

  async change(tenant: Workspace, { action, changes, ...plan }: Seen & Plan) {
    await this.#move(tenant, { action, changes }, async (tx, now) => {
      if (now.status === 'done') throw FINISHED();
      // Whoever has it already may have left the team since. That is no reason to refuse another note
      if (plan.owner !== now.owner) mustWork(plan.owner, await workers(tx));
      return { set: plan, type: 'action.changed', text: 'Action changed' };
    });
  }
  async start(tenant: Workspace, seen: Seen) {
    await this.#move(tenant, seen, async (_, now) => {
      if (now.status !== 'todo') throw new Fault('not-allowed', 'This action was started already.');
      return { set: { status: 'doing' }, type: 'action.changed', text: 'Action started' };
    });
  }
  /** Can be done again for one that is done, once it is known what came of it. */
  async finish(tenant: Workspace, form: Seen & { outcome: ActionOutcome; on: string }) {
    if (form.on > dayOf(new Date())) throw wrong('on', 'Choose today or earlier.');
    await this.#move(tenant, form, async (_, now, { stay, past }) => ({
      set: { status: 'done', outcome: form.outcome, doneOn: form.on },
      type: 'action.done',
      text: `${now.status === 'done' ? 'Outcome changed' : 'Action finished'}: ${{ stayed: stay, left: past, early: 'too early to say' }[form.outcome]}`,
    }));
  }
  async reopen(tenant: Workspace, seen: Seen) {
    await this.#move(tenant, seen, async (_, now) => {
      if (now.status !== 'done') throw new Fault('not-allowed', 'This action is open already.');
      return {
        set: { status: 'todo', outcome: null, doneOn: null },
        type: 'action.changed',
        text: 'Action reopened',
      };
    });
  }
  /** For one that was made by mistake. To finish it would count as a contact that never was. */
  async remove(tenant: Workspace, seen: Seen) {
    await this.#move(tenant, seen, async (_, now) => {
      if (now.status === 'done') throw FINISHED();
      return { set: null, type: 'action.changed', text: 'Action removed' };
    });
  }

  /**
   * Locks it, so that two people who press at once are not both told that they did it. The audit trail keeps what it was
   * before, but not the note, which may hold a name.
   */
  async #move(
    tenant: Workspace,
    { action: id, changes }: Seen,
    to: (
      tx: Tx,
      now: typeof actions.$inferSelect,
      question: Goal['question'],
    ) => Promise<{
      /** Null takes it away. */
      set: Partial<typeof actions.$inferInsert> | null;
      type: 'action.changed' | 'action.done';
      text: string;
    }>,
  ) {
    await this.#db.withTenant(tenant, async (tx) => {
      const [now] = await tx.select().from(actions).where(eq(actions.id, id)).for('update');
      if (!now) throw new Fault('not-found', 'This action is no longer here.');
      if (now.changes !== changes)
        throw new Fault(
          'not-allowed',
          'Somebody changed this action in the meantime, so nothing was saved. Look at it again first.',
        );
      const { question } = await goal(tx, now.goalId);
      const { set, type, text } = await to(tx, now, question);
      const mine = eq(actions.id, id);
      if (set)
        await tx
          .update(actions)
          .set({ ...set, changes: changes + 1 })
          .where(mine)
          .catch((error) => {
            // The index allows the same thing to be open once
            if (error.cause?.code !== '23505') throw error;
            throw new Fault('not-allowed', `This ${question.noun} has the same action open already.`);
          });
      else await tx.delete(actions).where(mine);
      const next = { ...now, ...set };
      const moved = TOLD.filter((what) => set === null || next[what] !== now[what]);
      const told = (from: { [what in (typeof TOLD)[number]]?: string | null | undefined }) =>
        Object.fromEntries(moved.map((what) => [what, from[what] ?? null]));
      await append(tx, tenant, {
        type,
        text,
        goal: now.goalId,
        ref: id,
        detail: {
          before: told(now),
          after: set && told(next),
          note_changed: set?.note !== undefined && set.note !== now.note,
        },
      });
    });
  }
}

/** What the audit trail says about a change. */
const TOLD = ['recordId', 'kind', 'owner', 'due', 'status', 'outcome', 'doneOn'] as const;
const FINISHED = () => new Fault('not-allowed', 'This action is finished. Reopen it first.');
const wrong = (field: string, message: string) =>
  new Fault('the-form-has-problems', 'Some of this needs changing.', { errors: [{ field, message }] });
/** Everybody who can work on actions now, by the matrix in section 5.2. */
async function workers(tx: Tx): Promise<string[]> {
  const found = await tx
    .select({ id: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.status, 'active'),
        inArray(
          memberships.role,
          ROLES.filter((role) => can(role, 'act')),
        ),
      ),
    );
  return found.map((m) => m.id);
}
function mustWork(owner: string, people: string[]) {
  if (!people.includes(owner)) throw wrong('owner', 'Choose somebody who can work on actions.');
}
