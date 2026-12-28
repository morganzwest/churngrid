import { DIGEST_BANDS, type DigestSettings, Fault, FIRST_DIGEST, newId } from '@churngrid/contract';
import { and, type Db, desc, eq, gte, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { type Goal, goal } from '@churngrid/settings';
import { nextSend } from './clock.ts';
import { letterOf, recipients, roundOf, together } from './lists.ts';
import { type How, type Person, same, stopped } from './people.ts';

const { digestPeople, digests, digestSends } = schema;
export type Workspace = Required<Tenant>;
/** Emails in the list of what was sent. */
const SENT = 200;
/** Account managers in the list, those who need a decision first. Every one of them is matched. */
const SHOWN = 1000;
/** Nobody gets the list, and somebody can put that right. */
const WAITS: How[] = ['nobody', 'several', 'away'];
/** Tests that one person can ask for in an hour. */
const TESTS = 10;

export interface DigestParts {
  db: Db;
  /** Where people open ChurnGrid. The only place that an email links to (SEC-26). */
  address: string;
  /** Everybody who belongs to the organisation at this moment. */
  people: (tenant: Workspace) => Promise<Person[]>;
}
export interface DigestPage {
  goal: Goal;
  settings: DigestSettings;
  next: Date | null;
  /** How many emails the next one would be, by the scores of now. */
  emails: number;
  /** Nobody was scored yet, so there is nothing to send. */
  scored: boolean;
  /** This installation can send email. */
  mail: boolean;
  managers: { manager: string; found: number; how: How; person: string | null; stopped: boolean }[];
  /** How many account managers there are, and how many of them wait for a decision. */
  all: number;
  waiting: number;
  /** Who can be chosen. */
  people: { id: string; name: string; email: string }[];
  sent: {
    id: string;
    at: Date;
    person: string;
    test: boolean;
    records: number | null;
    how: 'sent' | 'waiting' | 'refused' | 'late' | 'stopped';
  }[];
  /** Something is about to be sent. After a fault that can take long, so nobody is kept waiting for it. */
  working: boolean;
}

/** The weekly digest of a question: what somebody can choose about it, and how it will look (FR-149, FR-159). */
export class Digests {
  readonly #o: DigestParts & { mail: boolean };
  constructor(o: DigestParts & { mail: boolean }) {
    this.#o = o;
  }

  async page(tenant: Workspace, goalId?: string): Promise<DigestPage> {
    const people = await this.#o.people(tenant);
    const names = new Map(people.map((p) => [p.id, p.name]));
    const waits = ({ how }: { how: How }) => WAITS.includes(how);
    return this.#o.db.withTenant(tenant, async (tx) => {
      const round = await roundOf(tx, await goal(tx, goalId), people);
      const sent = await tx
        .select()
        .from(digestSends)
        .where(eq(digestSends.goalId, round.goal.id))
        // Of those that were due together, the ones that did not arrive first
        .orderBy(desc(digestSends.dueAt), sql`${digestSends.problem} is null`, digestSends.id)
        .limit(SENT);
      const { managers } = round;
      const waiting = managers.filter(waits);
      const shown = [...waiting, ...managers.filter((m) => !waits(m))].slice(0, SHOWN);
      return {
        ...{ all: managers.length, waiting: waiting.length },
        ...{ goal: round.goal, settings: round.settings, next: round.nextAt, scored: round.run !== null },
        mail: this.#o.mail,
        emails: [...recipients(round).values()].filter((r) => wanted(r, round.settings)).length,
        managers: shown.map(({ manager, found, how, person }) => {
          return { manager, found, how, person: person?.id ?? null, stopped: person !== null && stopped(person) };
        }),
        people: people.filter((p) => p.active).map(({ id, name, email }) => ({ id, name, email })),
        sent: sent.map((s) => ({
          ...{ id: s.id, at: s.sentAt ?? s.dueAt, person: names.get(s.userId) ?? '' },
          ...{ test: s.test, records: s.records, how: s.problem ?? (s.sentAt ? 'sent' : 'waiting') },
        })),
        working: sent.some((s) => s.mailAt !== null && s.mailTries < 2),
      };
    });
  }

  /** The email that whoever gets the list of this account manager would get now, and why it does not go out, if so. */
  async preview(
    tenant: Workspace,
    form: { goal: string; manager: string },
  ): Promise<{ to: string | null; why: 'off' | 'waits' | 'stopped' | 'empty' | null; subject: string; text: string }> {
    const people = await this.#o.people(tenant);
    return this.#o.db.withTenant(tenant, async (tx) => {
      const round = await roundOf(tx, await goal(tx, form.goal), people);
      const { person, how } = managerIn(round, form.manager);
      const { managers } = together(round, form.manager) ?? { managers: [] };
      const letter = await letterOf(tx, round, {
        ...{ to: person?.name ?? form.manager, managers, address: this.#o.address, test: false },
      });
      const { subject, text, found } = letter;
      const why = !person
        ? how === 'off'
          ? 'off'
          : 'waits'
        : stopped(person)
          ? 'stopped'
          : wanted({ person, found }, round.settings)
            ? null
            : 'empty';
      return { to: person?.name ?? null, why, subject, text };
    });
  }

  async set(tenant: Workspace, { goal: goalId, ...change }: { goal: string } & Change): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, goalId);
      const before = await held(tx, tenant, id);
      const now = { ...before, ...(change as Partial<DigestSettings>) };
      const { on, ...rest } = now;
      // One that is due at this moment stays so when only something else about it changes
      const moved = (['on', 'day', 'time'] as const).some((k) => before[k] !== now[k]);
      const nextAt = on ? nextSend(now, new Date(), await lastOf(tx, id)) : null;
      await tx
        .update(digests)
        .set({ ...rest, ...(moved ? { nextAt } : {}) })
        .where(eq(digests.goalId, id));
      const said = (Object.keys(change) as (keyof DigestSettings)[]).filter((k) => before[k] !== now[k]);
      for (const key of said)
        await append(tx, tenant, {
          ...(key === 'on'
            ? {
                type: on ? 'digest.on' : 'digest.off',
                text: on ? `Weekly digest switched on, ${now.day}s at ${now.time}` : 'Weekly digest switched off',
              }
            : { type: 'digest.changed', text: `Weekly digest: ${SAID[key]} changed to ${shown(now, key)}` }),
          ...{ goal: id, detail: { before: before[key], after: now[key] } },
        });
    });
  }

  /** Who gets the list of one account manager: a person, `none` for nobody, or by name again. */
  async choose(tenant: Workspace, form: { goal: string; manager: string; person: string | null }): Promise<void> {
    const people = await this.#o.people(tenant);
    await this.#o.db.withTenant(tenant, async (tx) => {
      const round = await roundOf(tx, await goal(tx, form.goal), people);
      const { manager, how, person: before } = managerIn(round, form.manager);
      const person = people.find((p) => p.id === form.person && p.active);
      if (form.person !== 'none' && form.person !== null && !person)
        throw new Fault('not-found', 'This person is not active in your organisation any more.');
      const [name, now] = [same(manager), { userId: person?.id ?? null, off: form.person === 'none' }];
      if (form.person === null)
        await tx
          .delete(digestPeople)
          .where(and(eq(digestPeople.goalId, round.goal.id), eq(digestPeople.manager, name)));
      else
        await tx
          .insert(digestPeople)
          .values({
            ...{ orgId: tenant.orgId, workspaceId: tenant.workspaceId, goalId: round.goal.id },
            ...{ manager: name, ...now },
          })
          .onConflictDoUpdate({ target: [digestPeople.goalId, digestPeople.manager], set: now });
      await append(tx, tenant, {
        type: 'digest.changed',
        // Whose list it is is in the data of the customer, and the trail keeps no names out of that
        text: person
          ? 'Weekly digest: chose who gets the list of one account manager'
          : `Weekly digest: the list of one account manager ${form.person === null ? 'goes by name again' : 'is not sent'}`,
        ...{ goal: round.goal.id, ref: person?.id ?? null, detail: { how, before: before?.id ?? null } },
      });
    });
  }

  /** Sends whoever asks the list of one account manager, as the settings are now. */
  async test(tenant: Workspace, form: { goal: string; manager: string }): Promise<void> {
    if (!this.#o.mail) throw new Fault('not-allowed', 'This installation is not set up to send email.');
    const people = await this.#o.people(tenant);
    await this.#o.db.withTenant(tenant, async (tx) => {
      const round = await roundOf(tx, await goal(tx, form.goal), people);
      const { manager } = managerIn(round, form.manager);
      const { id: userId } = tenant.actor;
      // Two that ask at the same moment would both see nine
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${userId} digest test`}, 0))`);
      const lately = await tx.$count(
        digestSends,
        and(eq(digestSends.userId, userId), digestSends.test, gte(digestSends.dueAt, sql`now() - interval '1 hour'`)),
      );
      if (lately >= TESTS) throw new Fault('too-many-requests', 'You had ten tests in the last hour. Try again later.');
      await tx.insert(digestSends).values({
        ...{ id: newId('digestSend'), orgId: tenant.orgId, workspaceId: tenant.workspaceId, goalId: round.goal.id },
        ...{ userId, dueAt: new Date(), test: true, testOf: manager },
      });
      await append(tx, tenant, {
        ...{ type: 'digest.test', text: 'Asked for a test of the weekly digest', goal: round.goal.id, ref: userId },
      });
    });
  }
}

type Change = { [K in keyof DigestSettings]?: DigestSettings[K] | undefined };
/** Whether somebody gets one this week. */
export const wanted = ({ person, found }: { person: Person; found: number }, { skip }: DigestSettings): boolean =>
  !stopped(person) && (found > 0 || !skip);

function managerIn({ managers }: Awaited<ReturnType<typeof roundOf>>, name: string) {
  const found = managers.find((m) => m.manager === name);
  if (!found) throw new Fault('not-found', 'Nobody looks after anyone by this name now. Load the page again.');
  return found;
}
/** The settings, held until this ends. The first change writes down the ones it began with. */
async function held(tx: Tx, { orgId, workspaceId }: Workspace, goalId: string): Promise<DigestSettings> {
  const { on: _, ...first } = FIRST_DIGEST;
  await tx
    .insert(digests)
    .values({ ...{ orgId, workspaceId, goalId }, ...first })
    .onConflictDoNothing();
  const [row] = await tx.select().from(digests).where(eq(digests.goalId, goalId)).for('update');
  if (!row) throw new Error('No settings of a digest');
  const { day, time, many, band, skip, names, nextAt } = row;
  return { on: nextAt !== null, day, time, many, band, skip, names };
}
/** When the last one was due that went to anybody. */
async function lastOf(tx: Tx, goalId: string): Promise<Date | undefined> {
  const [last] = await tx
    .select({ at: digestSends.dueAt })
    .from(digestSends)
    .where(and(eq(digestSends.goalId, goalId), eq(digestSends.test, false)))
    .orderBy(desc(digestSends.dueAt))
    .limit(1);
  return last?.at;
}
const SAID: Record<Exclude<keyof DigestSettings, 'on'>, string> = {
  day: 'the day',
  time: 'the time',
  many: 'how many are in each email',
  band: 'who is included',
  skip: 'what happens when there is nobody to look at',
  names: 'whether names are shown',
};
function shown(now: DigestSettings, key: Exclude<keyof DigestSettings, 'on'>): string {
  if (key === 'band') return DIGEST_BANDS[now.band].toLowerCase();
  if (key === 'skip') return now.skip ? 'nothing is sent' : 'an email says so';
  if (key === 'names') return now.names ? 'names' : 'IDs only';
  return String(now[key]);
}
