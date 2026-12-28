import { createHash, randomInt } from 'node:crypto';
import type { JevAnswers, Step } from '@churngrid/contract';
import { and, eq, inArray, isNotNull, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { over, tell } from '@churngrid/notifications';
import type { Handler, Work } from '@churngrid/queue';
import { Jev, LONGEST_NOTE, POUNDS_PER_TOKEN, type Question } from './jev.ts';
import { masked, type Names } from './masking.ts';
import {
  AWAY,
  announce,
  broke,
  caughtUp,
  change,
  type EnrichParts,
  ITSELF,
  inSeconds,
  later,
  type Next,
  NoAnswer,
  Off,
  queueWork,
  resting,
  service,
  type Workspace,
  wake,
} from './service.ts';

const { jevAnswers, jevSpend } = schema;
/** How many notes one job looks at, and how many seconds it takes at most, before it lets others have their turn. */
const [AT_MOST, MOST_TIME] = [600, 60];
/** How many are asked about at once. */
const AT_ONCE = 5;
/** So many in a row that cannot be read are the fault of the service, or of how it is asked. */
const FAILED = 10;
/** How long nothing starts beside a job that is at work. */
const WINDOW = 300;
/** As many answers as the engine is given at once. The questions of a workspace share them. */
const MOST = 500_000;
/** How many notes one of so many questions is asked about. More would be paid for and not used. */
export const room = (questions: number) => Math.floor(MOST / Math.max(1, questions));

/** What makes two questions the same one. */
export const questionKey = ({ ask, question, choices, model }: Question) =>
  short(JSON.stringify([ask, question, choices, model]));
/** The engine works out the same from the same text, so that no text has to be kept with its answer. */
export const noteKey = (note: string) => short(tidy(note));
const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
/** Without what the engine leaves out at both ends, and exactly that. */
export function tidy(note: string): string {
  // Letter by letter, because an expression takes minutes for notes that are full of spaces
  let [from, to] = [0, note.length];
  while (from < to && SPACE.test(note.charAt(from))) from++;
  while (to > from && SPACE.test(note.charAt(to - 1))) to--;
  return note.slice(from, to);
}
const SPACE = /^\p{White_Space}$/u;

/** What some recipes ask of which notes. The names in the tables are only read when something is sent. */
export interface Asks {
  names: () => Promise<Names>;
  of: { question: Question; notes: () => AsyncIterable<string> }[];
}
interface Due {
  question: Question;
  about: string;
  note: string;
  text: string;
}

/**
 * Asks about every note that has never been asked about, until all are done or the money for the month is spent. Then
 * `after` hears that facts may be others now.
 */
export const notes = (o: EnrichParts, read: (tenant: Workspace) => Promise<Asks>, after: Next): Handler => ({
  run: (work) => readNotes(o, work, read, after),
  stopped: broke('jev'),
});

async function readNotes(o: EnrichParts, work: Work, read: (tenant: Workspace) => Promise<Asks>, after: Next) {
  const { tenant } = work;
  /** The key has gone or is another. Whoever changed it may have counted on this job. */
  const again = { save: (tx: Tx) => queueWork(tx, tenant, 'jev') };
  const now = await o.db.withTenant(tenant, (tx) => service(tx, 'jev'));
  if (!now || now.problem === 'refused') return {};
  const asks = await read(tenant);
  const { due, count } = await unread(o, tenant, asks);
  const until = await o.db.withTenant(tenant, async (tx) => {
    if ((await service(tx, 'jev', true))?.key !== now.key) return null;
    const newest = tx
      .select({ at: sql`max(${jevAnswers.askedAt})` })
      .from(jevAnswers)
      .where(isNotNull(jevAnswers.value));
    await caughtUp(tx, 'jev', sql`(${newest})`);
    if (count === 0) {
      await change(tx, 'jev', { leftOver: 0, problem: null });
      await over(tx, 'jev', 'jev.stopped');
      await announce(tx, tenant, 'jev', after);
      return undefined;
    }
    // Another job may have begun too
    const rest = await resting(tx, 'jev');
    if (!rest) await change(tx, 'jev', { leftOver: count, restUntil: inSeconds(WINDOW) });
    return rest ?? false;
  });
  if (until === null) return again;
  if (until === undefined) return {};
  if (until) return { save: (tx: Tx) => later(tx, tenant, 'jev', until) };

  let started = Date.now();
  let left = count;
  let any = false;
  let stop: Stop | undefined;
  try {
    const names = await asks.names();
    // They can be in many old copies, and reading those takes a while
    started = Date.now();
    const asker = await open(o, tenant, work.id, now.key, names);
    let unclear: Done['unclear'] = [];
    // One whose answer gets lost stays unknown. So while nobody may be there, only one goes ahead of the others
    let many = now.problem === 'away' ? 1 : AT_ONCE;
    for (let i = 0; i < due.length && !stop; i += many, many = AT_ONCE) {
      work.signal.throwIfAborted();
      if (i > 0 && Date.now() - started > MOST_TIME * 1000) break;
      const batch = due.slice(i, i + many);
      const done = await asker(batch);
      stop = done.stop;
      any ||= done.answered.size > 0;
      unclear = done.answered.size > 0 ? [] : [...unclear, ...done.unclear];
      if (unclear.length >= FAILED) {
        // Those that nobody has read can be sent once it works again
        const unread = unclear.filter((u) => !u.sent).map((u) => u.due);
        await o.db.withTenant(tenant, (tx) => release(tx, unread));
        left += unread.length;
        stop = { why: 'away' };
      }
      left -= batch.length - done.open;
      await o.db.withTenant(tenant, (tx) => change(tx, 'jev', { leftOver: Math.max(0, left), problem: null }));
    }
  } catch (error) {
    if (error instanceof Off) return again;
    // The next try finds that it has to rest, and so never says that this one broke
    if (!work.signal.aborted)
      await o.db.withTenant(tenant, async (tx) => {
        if ((await service(tx, 'jev', true))?.key === now.key) await change(tx, 'jev', { problem: 'broken' });
      });
    throw error;
  }
  return {
    save: async (tx: Tx) => {
      const row = await service(tx, 'jev', true);
      if (row?.key !== now.key) return queueWork(tx, tenant, 'jev');
      // Somebody has raised the limit since this job came up against it
      if (stop?.why === 'limit' && row.monthlyLimit !== now.monthlyLimit) stop = undefined;
      // Nobody waits for an answer any more if the notes that are lost were the last ones
      if (stop?.why === 'away' && left <= 0) stop = undefined;
      const problem = stop && stop.why !== 'busy' ? stop.why : null;
      const next =
        problem === 'limit'
          ? nextMonth(new Date(started))
          : problem === 'away'
            ? inSeconds(AWAY)
            : stop
              ? inSeconds(stop.wait ?? 60)
              : null;
      await change(tx, 'jev', {
        problem,
        restUntil: problem === 'refused' ? null : next,
        ...(any ? { answeredAt: sql`now()` } : {}),
      });
      const say = (text: string) =>
        append(tx, { ...tenant, actor: ITSELF }, { type: 'connection.changed', text, ref: 'jev' });
      if (left <= 0 || problem) await announce(tx, tenant, 'jev', after);
      // Before the audit trail, which holds up everybody else's
      const stopped = problem === 'refused' || problem === 'limit';
      // Another reason needs something else from people, so they hear of it although they know the first
      if (!problem || (stopped && problem !== now.problem)) await over(tx, 'jev', 'jev.stopped');
      if (stopped) await tell(tx, tenant, { kind: 'jev.stopped', ref: 'jev' });
      if (problem === 'refused') return void (await say('Jev refused the key'));
      if (problem === 'limit' && now.problem !== 'limit') await say('Jev reached its monthly limit');
      if (left > 0) await later(tx, tenant, 'jev', next ?? new Date());
      else await wake(tx, 'jev');
    },
  };
}

/** Some of the notes that nobody has asked about yet, any of them, and how many there are. */
async function unread(o: EnrichParts, tenant: Workspace, asks: Asks): Promise<{ due: Due[]; count: number }> {
  const due: Due[] = [];
  let count = 0;
  for (const { question, notes } of asks.of) {
    const about = questionKey(question);
    const known = await o.db.withTenant(tenant, (tx) =>
      tx.select({ note: jevAnswers.note }).from(jevAnswers).where(eq(jevAnswers.question, about)),
    );
    const seen = new Set(known.map((k) => k.note));
    let many = known.length;
    for await (const written of notes()) {
      const text = tidy(written);
      const note = noteKey(text);
      if (!text || seen.has(note)) continue;
      if (++many > room(asks.of.length)) break;
      seen.add(note);
      count += 1;
      // Each has the same chance. If the money runs out, what is missing then says nothing about when it was written
      const place = due.length < AT_MOST ? due.length : randomInt(count);
      if (place < AT_MOST) due[place] = { question, about, note, text };
    }
  }
  // By their hashes, so not by their age
  return { due: due.sort((a, b) => (a.note < b.note ? -1 : 1)), count };
}

/** Cut at the end, because half an address would not be known for one. */
const sentAs = (text: string, names: Names) => masked(text, names).slice(0, LONGEST_NOTE);

interface Stop {
  why: 'refused' | 'busy' | 'away' | 'limit';
  wait?: number | undefined;
}
interface Done {
  answered: Map<Due, { value: number; sure: number }>;
  /** Asked, and there will be no answer. `sent`: it was read all the same. */
  unclear: { due: Due; sent: boolean }[];
  /** How many can still be asked about. */
  open: number;
  stop: Stop | undefined;
}
/**
 * Asks about a few notes at once. Each is written down before it is sent, so that whatever happens then, the same one
 * is never sent twice. One whose answer got lost on the way stays unknown.
 */
async function open(o: EnrichParts, tenant: Workspace, job: string | null, sealed: string, names: Names) {
  const { orgId, workspaceId } = tenant;
  const inside = <T>(work: (tx: Tx) => Promise<T>) =>
    o.db.withTenant(tenant, async (tx) => {
      const row = await service(tx, 'jev', true);
      if (row?.key !== sealed) throw new Off();
      return work(tx);
    });
  const jev = await inside(
    async (tx) =>
      new Jev(o.outside, { org: orgId, job, key: await o.vault.open(tx, tenant, 'connection.key', sealed) }),
  );
  return async (batch: Due[]): Promise<Done> => {
    const claimed = await inside(async (tx) => {
      const { spent, limit } = await money(tx);
      let tokens = spent;
      const fits = batch.filter((due) => {
        const more = roughly(due);
        if (tokens + more > limit) return false;
        tokens += more;
        return true;
      });
      const mine = fits.length
        ? await tx
            .insert(jevAnswers)
            .values(fits.map(({ about, note }) => ({ orgId, workspaceId, question: about, note })))
            .onConflictDoNothing()
            .returning({ question: jevAnswers.question, note: jevAnswers.note })
        : [];
      const got = fits.filter((d) => mine.some((m) => m.note === d.note && m.question === d.about));
      await spend(
        tx,
        tenant,
        got.reduce((sum, d) => sum + roughly(d), 0),
      );
      return { got, over: fits.length < batch.length };
    });
    const said = await Promise.all(
      claimed.got.map((due) =>
        jev.ask(due.question, sentAs(due.text, names)).catch((error: unknown) => {
          if (error instanceof NoAnswer) return error;
          throw error;
        }),
      ),
    );
    const done: Done = { answered: new Map(), unclear: [], open: 0, stop: claimed.over ? { why: 'limit' } : undefined };
    if (claimed.over) done.open = batch.length - claimed.got.length;
    const free: Due[] = [];
    let tokens = 0;
    for (const [i, due] of claimed.got.entries()) {
      const answer = said[i];
      if (!answer) continue;
      if (!(answer instanceof NoAnswer)) {
        done.answered.set(due, answer);
        tokens += answer.tokens - roughly(due);
        continue;
      }
      if (!answer.sent) tokens -= roughly(due);
      if (answer.why === 'unclear') done.unclear.push({ due, sent: answer.sent });
      else {
        done.stop = { why: answer.why, wait: answer.wait };
        if (!answer.sent) free.push(due);
      }
    }
    done.open += free.length;
    // Also after it was switched off: it has been paid for
    await o.db.withTenant(tenant, async (tx) => {
      for (const [{ about, note }, { value, sure }] of done.answered)
        await tx
          .update(jevAnswers)
          .set({ value, sure })
          .where(and(eq(jevAnswers.question, about), eq(jevAnswers.note, note)));
      await release(tx, free);
      await spend(tx, tenant, tokens);
    });
    return done;
  };
}
async function release(tx: Tx, some: Due[]): Promise<void> {
  for (const { about, note } of some)
    await tx.delete(jevAnswers).where(and(eq(jevAnswers.question, about), eq(jevAnswers.note, note)));
}

/** A little more than it will be, so that the limit holds. The real number comes with the answer. */
export const roughly = ({ question: { question, choices }, text }: Pick<Due, 'question' | 'text'>) =>
  Math.ceil((Math.min(text.length, LONGEST_NOTE) + question.length + choices.join('').length) / 3) + 100;
const thisMonth = sql`date_trunc('month', now() at time zone 'UTC')::date`;
function nextMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}
/** In tokens. */
async function money(tx: Tx): Promise<{ spent: number; limit: number }> {
  const [row] = await tx.select().from(jevSpend).where(eq(jevSpend.month, thisMonth));
  const pounds = (await service(tx, 'jev'))?.monthlyLimit ?? 0;
  return { spent: row?.tokens ?? 0, limit: Math.floor(pounds / POUNDS_PER_TOKEN) };
}
/** What was spent this month, in pounds. */
export const spentOn = async (tx: Tx) => (await money(tx)).spent * POUNDS_PER_TOKEN;
async function spend(tx: Tx, { orgId, workspaceId }: Workspace, tokens: number): Promise<void> {
  if (tokens === 0) return;
  await tx
    .insert(jevSpend)
    .values({ orgId, workspaceId, month: thisMonth, tokens: Math.max(0, tokens) })
    .onConflictDoUpdate({
      target: [jevSpend.orgId, jevSpend.workspaceId, jevSpend.month],
      set: { tokens: sql`greatest(0, ${jevSpend.tokens} + ${tokens})` },
    });
}

/**
 * What is known, for the engine, for each step that asks: about every note, or only about those that are `written`.
 * Undefined while nobody has switched it on.
 */
export async function noteFacts(
  tx: Tx,
  steps: Extract<Step, { kind: 'jev' }>[],
  written?: string[],
): Promise<JevAnswers[] | undefined> {
  if (steps.length === 0 || !(await service(tx, 'jev'))) return undefined;
  const all: JevAnswers[] = [];
  const only = written && inArray(jevAnswers.note, [...new Set(written.map(noteKey))]);
  for (const step of steps) {
    const kept = await tx
      .select({ note: jevAnswers.note, value: jevAnswers.value })
      .from(jevAnswers)
      .where(and(eq(jevAnswers.question, questionKey(step)), isNotNull(jevAnswers.value), only))
      // By their hashes: if there are too many, those that are left out are of all ages
      .orderBy(jevAnswers.note)
      .limit(room(steps.length));
    all.push({ step: step.id, answers: Object.fromEntries(kept.map((k) => [k.note, k.value ?? 0])) });
  }
  return all;
}

export interface Trial {
  /** The notes as they are sent, and what came back. Null: no answer. */
  shown: { note: string; answer: { value: number; sure: number } | null }[];
  /** Why there are no more. */
  stop: Stop['why'] | null;
}
/** Asks about a few notes for somebody who is still thinking about a question (FR-58). They count like all others. */
export async function tryQuestion(
  o: EnrichParts,
  tenant: Workspace,
  form: { question: Question; notes: string[]; names: Names },
): Promise<Trial> {
  const { question, names } = form;
  const about = questionKey(question);
  const all = form.notes.map((written): Due => {
    const text = tidy(written);
    return { question, about, note: noteKey(text), text };
  });
  const row = await o.db.withTenant(tenant, (tx) => service(tx, 'jev'));
  if (!row) throw new Off();
  const kept = () =>
    o.db.withTenant(tenant, (tx) =>
      tx
        .select()
        .from(jevAnswers)
        .where(
          and(
            eq(jevAnswers.question, about),
            inArray(
              jevAnswers.note,
              all.map((d) => d.note),
            ),
          ),
        ),
    );
  const before = await kept();
  const ask = await open(o, tenant, null, row.key, names);
  const fresh = all.filter((d) => !before.some((k) => k.note === d.note));
  const { stop } = fresh.length > 0 ? await ask(fresh) : { stop: undefined };
  const after = await kept();
  return {
    shown: all.map(({ note, text }) => {
      const found = after.find((k) => k.note === note);
      const answer =
        found && found.value !== null && found.sure !== null ? { value: found.value, sure: found.sure } : null;
      return { note: sentAs(text, names), answer };
    }),
    stop: stop?.why ?? null,
  };
}
