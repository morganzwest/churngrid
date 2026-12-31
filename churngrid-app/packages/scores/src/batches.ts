import {
  type ColumnPlan,
  type Fact,
  Fault,
  type FileProfile,
  idOf,
  isTested,
  MOST_SENT,
  newId,
  type PublicAnswer,
  RecordsResult,
  type Refusal,
  ScoreSentResult,
  type SentLine,
  SentRecord,
  type Warning,
} from '@churngrid/contract';
import { and, type Db, desc, eq, gt, isNotNull, isNull, lte, schema, sql, type Tx, versionTested } from '@churngrid/db';
import { companyFacts, companyNumber, noteFacts, tidy } from '@churngrid/enrich';
import { append } from '@churngrid/ledger';
import { newest } from '@churngrid/maps';
import { CannotDo, cancel, enqueue, type Handler, NotYet, type Work } from '@churngrid/queue';
import { asksAbout, asksJev, dayOf, type WithEngine } from '@churngrid/recipes';
import { goal, goalCalled } from '@churngrid/settings';
import {
  askReader,
  askService,
  Copies,
  erasedIn,
  forgetUpload,
  lookOf,
  mine,
  type Row,
  tooManyWays,
  useUpload,
  type Workspace,
} from '@churngrid/sources';
import type { Item } from '@churngrid/storage';
import { z } from 'zod';
import { Hourly } from './hourly.ts';
import { isKnown, Meanwhile, madeBefore, type Retry, remember } from './retries.ts';
import {
  liveId,
  lookedAt,
  mainOf,
  noCompany,
  type State,
  sentOne,
  stateOf,
  wasErased,
  writtenTooOften,
} from './single.ts';
import {
  type Band,
  bandOf,
  cell,
  cut,
  inWords,
  money,
  plain,
  type Reason,
  reason,
  reasonsIn,
  rounded,
  shortReasons,
  valueAtRisk,
} from './words.ts';
import { notStopped } from './work.ts';

const { batches, jobs, modelVersions } = schema;
type Batch = typeof batches.$inferSelect;
type File = Extract<Item, { kind: 'batch' }>['file'];
export const TOGETHER = 'batch';
const HOUR = 3600;
/** In one workspace, before they are scored. */
const MOST_WAITING = 10;
/** In one workspace, of the last week. */
const MOST_KEPT = 500;
/** One record with everything about it. */
const LONGEST_LINE = 1024 * 1024;
/** All of them. */
const LARGEST = 256 * 1024 * 1024;
const MOST_ERRORS = 50;
/** As many as a list has room for. The rest is in the file for a spreadsheet. */
const SHOWN = 12;
/** On the page. Another system can send some every hour, and those must not push out what a person has sent. */
const [FILES, FROM_OTHERS] = [200, 20];
const Refs = z.object({ batch: idOf('batch') });

/** What is said about all of them once they are scored. It is kept with the batch, so it is small. */
interface Ended {
  version: number;
  /** False when nobody could test that version (FR-183). */
  tested: boolean;
  day: string;
  high: number;
  medium: number;
  months: number;
  scored: number;
  /** At high risk, of those scored. */
  risky: number;
  starting_point: number | null;
  facts: Fact[];
  windows: number[];
  riskiest: { row: number; id: string; name: string | null; chance: number; band: Band; reasons: Reason[] }[];
  wrong: { row: number; id: string | null; problems: Warning[] }[];
  /** The sheet that was read, if the file had several tables. */
  sheet: string | null;
  /** Tables that the version looks at, and no file of one table can hold. */
  others: string[];
  /** Columns that the file has not got, those that were not used, and dates whose order of day and month was assumed. */
  missing: string[];
  unused: string[];
  assumed: string[];
  /** Rows with more values than headings, and the first few of them. */
  skipped: number;
  skipped_rows: number[];
}
export interface BatchRow {
  id: string;
  at: Date;
  person: string;
  /** What the file was called. Null for what came over the API. */
  name: string | null;
  status: 'waiting' | 'running' | 'done' | 'failed';
  progress: number;
  records: number | null;
  problem: string | null;
  until: Date;
}
export interface BatchPage extends BatchRow {
  working: boolean;
  result: Omit<Ended, 'facts' | 'windows' | 'starting_point' | 'months'> | null;
}

/** Many records at once that are in no source: sent over the API, or as a file (FR-91). None is kept as a client. */
export class Batches {
  readonly #o: Pick<WithEngine, 'db' | 'store'>;
  readonly #copies: Copies;
  readonly #read = new Hourly();
  constructor(o: Pick<WithEngine, 'db' | 'store'>, copies: Copies) {
    this.#o = o;
    this.#copies = copies;
  }

  /**
   * A line of JSON for each record. They are checked and stored as they arrive, so that never all of them are in memory.
   * `retry` can only be asked for once everything has been read. `again` is the part of it that is known before.
   */
  async send(
    tenant: Workspace,
    sent: {
      goal: string;
      lines: AsyncIterable<Uint8Array>;
      again?: Retry['key'] | undefined;
      retry: () => Retry | undefined;
    },
  ): Promise<PublicAnswer<'POST /goals/{goal}/batches'>> {
    const id = newId('batch');
    const found = await this.#in(tenant, async (tx) => {
      if (sent.again && (await isKnown(tx, tenant, sent.again))) return;
      const state = await stateOf(tx, { goal: sent.goal, sent: true });
      await begin(tx, tenant, { id, goalId: state.goal.id });
      return state;
    });
    if (!found) {
      // It has been answered already, however many are waiting now and whatever is live. It only has to be the same
      for await (const _ of linesOf(sent.lines));
      const retry = sent.retry();
      return this.#in(tenant, async (tx) => {
        const made = retry && (await madeBefore(tx, tenant, retry));
        if (!made) throw new Fault('too-many-requests', 'Send it again.', { wait: 1 });
        return aboutIt(await batchOf(tx, made));
      });
    }
    const state = found;
    let [records, right] = [0, 0];
    const errors: { field: string; message: string }[] = [];
    let stopped: unknown;
    async function* checked() {
      try {
        for await (const { number, line } of linesOf(sent.lines)) {
          if (++records > MOST_SENT)
            throw tooMuch(`At most ${MOST_SENT.toLocaleString('en-GB')} records can be sent at once.`);
          const read = lineOf(state, number, line);
          if (read.one) right++;
          for (const { field, message } of read.problems ?? [])
            if (errors.length < MOST_ERRORS) errors.push({ field: field ?? '', message: `Line ${number}: ${message}` });
          yield Buffer.from(`${JSON.stringify(read)}\n`);
        }
        if (records === 0) throw new Fault('the-form-has-problems', 'Send a line of JSON for each record.');
        if (right === 0)
          throw new Fault('the-record-has-problems', 'No line could be used. Fix what is listed and send them again.', {
            errors,
          });
      } catch (error) {
        stopped = error;
        throw error;
      }
    }
    const end = () =>
      this.#in(tenant, async (tx) => {
        const retry = sent.retry();
        const made = retry && (await madeBefore(tx, tenant, retry));
        if (made) return made;
        await append(tx, tenant, {
          type: 'scores.file',
          text: `${records.toLocaleString('en-GB')} ${records === 1 ? 'record' : 'records'} sent to be scored, and not kept`,
          goal: state.goal.id,
          ref: id,
        });
        // The same request may have ended while this one waited to write that
        if (retry && (await isKnown(tx, tenant, retry.key))) throw new Meanwhile();
        await start(tx, tenant, id, records);
        if (retry) await remember(tx, tenant, retry, id);
        return id;
      });
    let kept = '';
    try {
      await this.#o.store.write(tenant, fileOf(id, 'records.jsonl'), checked()).catch((error) => {
        throw stopped ?? error;
      });
      kept = await end().catch((error) => {
        // The same request got there first, so there is one now
        if (error instanceof Meanwhile) return end();
        throw error;
      });
    } finally {
      if (kept !== id) await forget(this.#o, tenant, id);
    }
    return this.#in(tenant, async (tx) => aboutIt(await batchOf(tx, kept)));
  }

  /** A file that has been sent and looked at. The names of its columns say which is which. */
  async file(tenant: Workspace, form: { goal: string; upload: string }): Promise<{ id: string }> {
    const { state, columns, upload } = await this.#in(tenant, async (tx) => {
      const state = await stateOf(tx, { goal: form.goal, sent: true });
      return { state, columns: await columnsNow(tx, state), upload: await mine(tx, tenant, form.upload) };
    });
    if (upload.status !== 'ready') throw new Fault('not-allowed', 'This file cannot be used. Add it again.');
    // The same is done once more when it is read. This only says at once what somebody has to put right
    match(state, columns, await lookOf(this.#o, tenant, upload));
    const id = newId('batch');
    await this.#in(tenant, async (tx) => {
      await append(tx, tenant, {
        type: 'scores.file',
        text: 'A file sent to be scored, and not kept',
        goal: state.goal.id,
        ref: id,
      });
      await begin(tx, tenant, { id, goalId: state.goal.id, name: upload.name, uploadId: upload.id });
      await useUpload(tx, upload.id);
      await start(tx, tenant, id, null);
    });
    return { id };
  }

  /** Those of the last week, the newest first. */
  async list(
    tenant: Workspace,
    form: { goal?: string | undefined },
  ): Promise<{ files: BatchRow[]; working: boolean; main: { table: string; id: string } | null }> {
    return this.#in(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const its = eq(batches.goalId, id);
      const found = [
        ...(await some(tx, and(its, isNotNull(batches.name))).limit(FILES)),
        ...(await some(tx, and(its, isNull(batches.name))).limit(FROM_OTHERS)),
      ];
      const files = found.map(rowOf).sort((a, b) => b.at.getTime() - a.at.getTime());
      return { files, working: files.some(isOpen), main: await mainOf(tx, id) };
    });
  }

  async one(tenant: Workspace, id: string): Promise<BatchPage> {
    return this.#in(tenant, async (tx) => {
      const found = await batchOf(tx, id);
      const row = rowOf(found);
      const { result } = found.batch;
      if (!result) return { ...row, working: isOpen(row), result: null };
      const { facts: _, windows: _w, starting_point: _s, months: _m, ...shown } = result as Ended;
      return { ...row, working: false, result: { ...shown, tested: found.tested } };
    });
  }

  /** All of it for a spreadsheet, each row where it was. Written down, because it leaves ChurnGrid. */
  async copy(tenant: Workspace, id: string): Promise<AsyncIterable<Uint8Array>> {
    await this.#in(tenant, async (tx) => {
      const { batch } = await batchOf(tx, id);
      if (!batch.result) throw new Fault('not-allowed', 'These have not been scored yet.');
      await append(tx, tenant, {
        type: 'scores.copied',
        text: 'Scores of a file copied as CSV',
        goal: batch.goalId,
        ref: id,
      });
    });
    return this.#o.store.read(tenant, fileOf(id, 'scores.csv'));
  }

  /** Stops it if it has not ended, and deletes all of it. */
  async remove(tenant: Workspace, id: string): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const { batch } = await batchOf(tx, id);
      await append(tx, tenant, {
        type: 'scores.file',
        text: batch.result || batch.problem ? 'A scored file was deleted' : 'Scoring a file was stopped',
        goal: batch.goalId,
        ref: id,
      });
      if (batch.jobId) await cancel(tx, batch.jobId);
      if (batch.uploadId) await forgetUpload(tx, batch.uploadId);
      // Nobody sees it any more, and if this stops here it is deleted with those whose week is over
      await tx.update(batches).set({ until: sql`now()` }).where(eq(batches.id, id));
    });
    // Whoever is still at work on it clears up behind itself
    await forget(this.#o, tenant, id);
  }

  /** As another system reads it, some at a time (FR-122). Written down once an hour, because it leaves ChurnGrid. */
  async read(
    tenant: Workspace,
    form: { goal: string; batch: string; limit: number; cursor?: string | undefined; reasons: 'top' | 'all' },
  ): Promise<PublicAnswer<'GET /goals/{goal}/batches/{batch}'>> {
    const from = Number(form.cursor ?? 0);
    if (!/^\d{0,9}$/.test(form.cursor ?? ''))
      throw new Fault('the-form-has-problems', 'Fix what is listed and ask again.', {
        errors: [{ field: 'cursor', message: 'Use the next_cursor of an answer as it is.' }],
      });
    let written = '';
    const found = await this.#in(tenant, async (tx) => {
      const { id: goalId } = await goalCalled(tx, form.goal);
      const found = await batchOf(tx, form.batch, goalId);
      const reading = `${tenant.actor.id} ${form.batch}`;
      if (found.batch.result && this.#read.due(reading)) {
        await append(tx, tenant, {
          type: 'scores.copied',
          text: 'Scores of records that were sent together read by another system',
          goal: goalId,
          ref: form.batch,
        });
        written = reading;
      }
      return found;
    });
    if (written) this.#read.done(written);
    const result = found.batch.result as Ended | null;
    const shown = [];
    if (result)
      for await (const rows of this.#copies.ofBatch(tenant, form.batch, { from, until: from + form.limit }))
        shown.push(...rows);
    const all = found.batch.records ?? 0;
    return {
      ...aboutIt(found),
      results: result ? shown.map((row) => forOthers(answerIn(result, row), result, form.reasons)) : [],
      next_cursor: result && from + form.limit < all ? String(from + form.limit) : null,
    };
  }

  #in<T>(tenant: Workspace, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#o.db.withTenant(tenant, work);
  }
}

const fileOf = (batch: string, file: File) => ({ kind: 'batch', batch, file }) as const;
const tooMuch = (message: string) => new Fault('the-form-has-problems', message);

/** Written down before anything is stored, so that what is broken off is still deleted after a week. */
async function begin(
  tx: Tx,
  { orgId, workspaceId, actor }: Workspace,
  batch: Pick<Batch, 'id' | 'goalId'> & Partial<Batch>,
): Promise<void> {
  await hasRoom(tx);
  await tx.insert(batches).values({ orgId, workspaceId, person: actor.id, route: actor.route, ...batch });
}
async function hasRoom(tx: Tx): Promise<void> {
  const waiting = and(isNotNull(batches.jobId), isNull(batches.result), isNull(batches.problem));
  if ((await tx.$count(batches, waiting)) >= MOST_WAITING)
    throw new Fault(
      'too-many-requests',
      `${MOST_WAITING} files or batches are waiting to be scored. Try again in a minute.`,
      { wait: 60 },
    );
  if ((await tx.$count(batches, isNotNull(batches.jobId))) >= MOST_KEPT)
    throw new Fault(
      'too-many-requests',
      `${MOST_KEPT} files and batches are kept already. Each is deleted after 7 days.`,
      { wait: 3600 },
    );
}
/** After something was written in the audit trail, where one waits for the other, so that no two find the last place. */
async function start(tx: Tx, tenant: Workspace, id: string, records: number | null): Promise<void> {
  await hasRoom(tx);
  const jobId = await enqueue(tx, tenant, { kind: TOGETHER, refs: { batch: id } });
  await tx.update(batches).set({ jobId, records }).where(eq(batches.id, id));
}
export async function forget(
  o: Pick<WithEngine, 'db' | 'store'>,
  tenant: Workspace,
  id: string,
  too?: (tx: Tx) => Promise<unknown>,
): Promise<void> {
  // The files first. If this stops half way, the row is still there to say what is left
  await o.store.removeBatch(tenant, id);
  await o.db.withTenant(tenant, async (tx) => {
    await too?.(tx);
    await tx.delete(batches).where(eq(batches.id, id));
  });
}

const some = (tx: Tx, which: ReturnType<typeof and>) =>
  tx
    .select({ batch: batches, status: jobs.status, progress: jobs.progress, tested: versionTested })
    .from(batches)
    .innerJoin(jobs, eq(jobs.id, batches.jobId))
    // Results that were kept before an update may not say whether their version was tested
    .leftJoin(
      modelVersions,
      and(
        eq(modelVersions.goalId, batches.goalId),
        sql`${modelVersions.number} = (${batches.result} ->> 'version')::integer`,
      ),
    )
    .where(and(which, gt(batches.until, sql`now()`)))
    .orderBy(desc(batches.at), desc(batches.id))
    .$dynamic();
type Found = Awaited<ReturnType<typeof some>>[number];
async function batchOf(tx: Tx, id: string, goalId?: string): Promise<Found> {
  const [found] = await some(tx, eq(batches.id, id));
  if (!found || (goalId !== undefined && found.batch.goalId !== goalId))
    throw new Fault('not-found', 'This is not here. Files and batches are deleted after 7 days.');
  return found;
}
const statusOf = ({ batch, status }: Found): BatchRow['status'] =>
  batch.result ? 'done' : batch.problem ? 'failed' : status === 'running' ? 'running' : 'waiting';
const isOpen = ({ status }: BatchRow) => status === 'waiting' || status === 'running';
function rowOf(found: Found): BatchRow {
  const { id, at, person, name, records, problem, until } = found.batch;
  return { id, at, person, name, records, problem, until, status: statusOf(found), progress: found.progress };
}
function aboutIt(found: Found): PublicAnswer<'POST /goals/{goal}/batches'> {
  const { id, at, records, problem, until } = found.batch;
  const result = found.batch.result as Ended | null;
  return {
    batch_id: id,
    status: statusOf(found),
    at: at.toISOString(),
    delete_at: until.toISOString(),
    records: records ?? 0,
    ...(result && {
      model_version: result.version,
      model_tested: found.tested,
      scored: result.scored,
      high: result.risky,
    }),
    ...(problem === null ? {} : { problem }),
  };
}

/** One line of the answers, whatever became of it. */
interface Answer {
  row: number;
  id: string | null;
  name: string | null;
  problems: Warning[];
  score: null | { chance: number; band: Band; value: number | null; chances: [string, number][]; reasons: Reason[] };
  warnings: Warning[];
}
function answerIn(all: Pick<Ended, 'facts' | 'windows' | 'months' | 'high' | 'medium'>, row: Row): Answer {
  const text = (name: string) => (typeof row[name] === 'string' ? row[name] : null);
  const number = (name: string) => (typeof row[name] === 'number' ? row[name] : null);
  const said = (name: string): Warning[] => JSON.parse(text(name) ?? '[]');
  const chance = number('probability');
  return {
    row: Number(row.row),
    id: text('record_id'),
    name: text('name'),
    problems: said('problems'),
    warnings: said('warnings'),
    score:
      chance === null
        ? null
        : {
            chance,
            band: bandOf(chance, all),
            value: valueAtRisk(chance, number('money'), number('term'), all.months),
            chances: all.windows.length < 2 ? [] : all.windows.map((n) => [String(n), number(`within_${n}`) ?? 0]),
            reasons: reasonsIn(all.facts, row).map((r) => reason(all.facts, r)),
          },
  };
}
const TOP = 5;
function forOthers({ row, id, problems, warnings, score }: Answer, { starting_point }: Ended, reasons: 'top' | 'all') {
  const own = { row, record_id: id };
  if (!score) return { ...own, problems };
  return {
    ...own,
    probability: rounded(score.chance, 4),
    band: score.band,
    ...(score.chances.length > 0
      ? { chances: Object.fromEntries(score.chances.map(([days, chance]) => [days, rounded(chance, 4)])) }
      : {}),
    starting_point: rounded(starting_point ?? 0, 4),
    ...money(score.value),
    reasons: score.reasons.slice(0, reasons === 'all' ? undefined : TOP).map(plain),
    warnings,
  };
}

/** Every line that is not blank, with its number, whatever pieces it arrives in. What is `ours` was checked before. */
export async function* linesOf(
  bytes: AsyncIterable<Uint8Array>,
  ours = false,
): AsyncGenerator<{ number: number; line: string }> {
  let held: Uint8Array[] = [];
  let [length, all, number] = [0, 0, 0];
  const whole = () => {
    number++;
    const line = Buffer.concat(held)
      .toString('utf8')
      .replace(/^\ufeff/, '')
      .trim();
    held = [];
    length = 0;
    return line;
  };
  for await (const piece of bytes) {
    all += piece.length;
    if (all > LARGEST && !ours) throw tooMuch(`At most ${LARGEST / 1024 ** 2} MB can be sent at once.`);
    let from = 0;
    for (let to = piece.indexOf(10); to >= 0; to = piece.indexOf(10, from)) {
      held.push(piece.subarray(from, to));
      from = to + 1;
      const line = whole();
      if (line) yield { number, line };
      // Blank ones take time too
      else if (number > 2 * MOST_SENT && !ours)
        throw tooMuch('Most of these lines are blank. Send a line for each record.');
    }
    held.push(piece.subarray(from));
    length += piece.length - from;
    if (length > LONGEST_LINE && !ours)
      throw tooMuch(`Line ${number + 1} is longer than 1 MB. Send a line for each record.`);
  }
  const line = whole();
  if (line) yield { number, line };
}

/** A record that can go to the engine, or what is wrong with it. The engine looks at the values themselves. */
export function lineOf(state: Pick<State, 'map' | 'tables' | 'called'>, row: number, line: string): SentLine {
  let given: unknown;
  try {
    given = JSON.parse(line);
  } catch {
    return { row, id: null, problems: [{ field: null, message: 'This is not JSON.' }] };
  }
  const { data, error } = SentRecord.safeParse(given);
  if (!data) {
    const problems = error.issues
      .slice(0, MOST_ERRORS)
      .map(({ path, message }) => ({ field: cut(path.join('.'), 300) || null, message: cut(message, 500) }));
    return { row, id: null, problems };
  }
  const { record, related = {} } = data;
  const id = cut(tidy(String(record[state.map.id] ?? '')), 200) || null;
  try {
    if (!id) throw new Fault('the-record-has-problems', '', { errors: [NO_ID(state.map.id)] });
    return { row, id, one: sentOne(state, { record, related }).one };
  } catch (fault) {
    if (!(fault instanceof Fault)) throw fault;
    return { row, id, problems: fault.errors.map(({ field, message }) => ({ field: field || null, message })) };
  }
}
const NO_ID = (field: string) => ({ field, message: 'Every record needs an ID.' });

/** The columns of the main table, with what its source calls them now. */
async function columnsNow(tx: Tx, { map }: State): Promise<ColumnPlan[]> {
  return (await newest(tx)).find((t) => t.table.id === map.main)?.columns ?? [];
}
/** Which column of a file is which, by their names. Of several sheets it is the one with the most that are known. */
export function match(
  { map, tables, recipe }: Pick<State, 'map' | 'tables' | 'recipe'>,
  columns: ColumnPlan[],
  found: FileProfile,
): Pick<Ended, 'missing' | 'unused' | 'assumed' | 'sheet' | 'others'> & {
  table: string | null;
  columns: ColumnPlan[];
} {
  const same = (name: string | undefined) => name?.trim().toLowerCase();
  const read = found.tables.map((table) => {
    const find = (name: string | undefined) => table.columns.find((o) => same(o.name) === same(name));
    const plans = columns.flatMap(({ called, ...c }): ColumnPlan[] => {
      // As its source calls it now, or as it is called here, unless that is the name of another one there by now
      const taken = columns.some((o) => o.name !== c.name && same(o.called) === same(c.name));
      const own = find(called ?? c.name) ?? (taken ? undefined : find(c.name));
      if (!own) return [];
      return [{ ...c, writing: own.writing, ...(own.name === c.name ? {} : { called: own.name }) }];
    });
    return { table, plans };
  });
  const [best] = read
    .filter(({ plans }) => plans.some((c) => c.name === map.id))
    .sort((a, b) => b.plans.length - a.plans.length);
  if (!best) {
    const main = tables.find((t) => t.table === map.main)?.name ?? '';
    throw new Fault('the-form-has-problems', 'This file cannot be scored.', {
      errors: [
        {
          field: 'file',
          message: `No column is called “${map.id}”. Name the columns as in “${main}”, so that ChurnGrid can tell which is which.`,
        },
      ],
    });
  }
  const has = new Set(best.plans.map((c) => c.name));
  const taken = new Set(best.plans.map((c) => c.called ?? c.name));
  return {
    table: best.table.name,
    sheet: found.tables.length > 1 ? best.table.name : null,
    others: tables
      .filter((t) => recipe.steps.some((s) => s.on && s.kind === 'join' && s.table === t.table))
      .map((t) => t.name),
    columns: best.plans,
    missing: [...lookedAt(map, recipe)].filter((name) => !has.has(name)),
    unused: best.table.columns.map((c) => c.name).filter((name) => !taken.has(name)),
    // Only where it is read as a date here
    assumed: best.plans
      .filter((c) => c.type === 'date' && best.table.columns.some((o) => o.assumed && o.name === (c.called ?? c.name)))
      .map((c) => c.name),
  };
}

type Read =
  | Pick<Ended, 'missing' | 'unused' | 'assumed' | 'sheet' | 'others' | 'skipped' | 'skipped_rows'>
  | { refused: Refusal };
const NOTHING_ODD: Read = {
  ...{ missing: [], unused: [], assumed: [], sheet: null, others: [], skipped: 0, skipped_rows: [] },
};
export const scoreTogether = (o: WithEngine): Handler => {
  const copies = new Copies(o.store);
  return {
    async run(work) {
      const { tenant } = work;
      const { batch: id } = Refs.parse(work.refs);
      const found = await o.db
        .withTenant(tenant, async (tx) => {
          const [batch] = await tx.select().from(batches).where(eq(batches.id, id));
          if (!batch) return;
          const state = await stateOf(tx, { goal: batch.goalId, sent: true });
          const upload = batch.uploadId ? await mine(tx, tenant, batch.uploadId) : undefined;
          return { batch, state, columns: await columnsNow(tx, state), upload };
        })
        .catch((error) => {
          throw error instanceof Fault ? new CannotDo(error.message) : error;
        });
      // Somebody deleted it, or its week is over
      if (!found) {
        await o.store.removeBatch(tenant, id);
        return {};
      }
      const { batch, state, columns, upload } = found;
      const { goal: asked, map, model, bands, recipe } = state;
      const read: Read = upload
        ? // At every try, because another version may have gone live and look at other columns
          await readFile(o, work, { id, state, columns, upload })
        : NOTHING_ODD;
      if ('refused' in read) {
        const { title, text } = read.refused;
        return { save: (tx) => failed(tx, tenant, batch, `${title}. ${text}`) };
      }
      await withoutRefused(o, tenant, id, state);
      work.progress(30, 'Scoring them');
      // A try before this one may have left these, and nothing is ever written over
      for (const file of ['scores.parquet', 'scores.csv'] as const) await o.store.remove(tenant, fileOf(id, file));
      const pass = (file: 'manifest' | 'model') =>
        o.store.pass(tenant, { kind: 'model', version: model.id, file }, HOUR);
      const outside = await companiesOf(o, tenant, id, asksAbout(recipe));
      // A file has no rows of other tables, and so no notes
      const jev = upload ? undefined : await o.db.withTenant(tenant, (tx) => noteFacts(tx, asksJev(recipe, map)));
      const day = dayOf(new Date());
      const result = ScoreSentResult.parse(
        await askService(
          o.engine,
          o.tokens,
          work,
          { for: 'engine', kind: 'score' },
          {
            do: 'sent',
            bundle: {
              manifest: await pass('manifest'),
              model: await pass('model'),
              fingerprint: model.result.fingerprint,
            },
            map,
            recipe,
            tables: state.tables,
            as_of: day,
            ...outside,
            ...(jev ? { jev } : {}),
            records: await o.store.pass(tenant, fileOf(id, 'records.jsonl'), HOUR),
            results: await o.store.passToWrite(tenant, fileOf(id, 'scores.parquet'), HOUR),
          },
          (percent, doing) => work.progress(30 + percent * 0.6, doing),
        ),
      );
      work.progress(90, 'Writing the list');
      const ended: Ended = {
        version: model.number,
        tested: isTested(model.result),
        day,
        ...bands,
        months: asked.question.value_months,
        scored: result.scored,
        risky: 0,
        starting_point: result.starting_point,
        facts: result.facts,
        windows: result.windows,
        riskiest: [],
        wrong: [],
        ...read,
      };
      await o.store.write(tenant, fileOf(id, 'scores.csv'), asCsv(copies.ofBatch(tenant, id), ended));
      const records = result.scored + result.refused;
      return {
        save: async (tx) => {
          await append(tx, tenant, {
            type: 'scores.file',
            text: `${result.scored.toLocaleString('en-GB')} of ${records.toLocaleString('en-GB')} ${records === 1 ? 'record' : 'records'} scored with version ${model.number}, and not kept`,
            goal: asked.id,
            ref: id,
            detail: { version: model.number, results: result.results.fingerprint },
          });
          // After that, because whoever puts a version live writes there too (FR-105)
          if ((await liveId(tx, asked.id)) !== model.id) throw new NotYet();
          await notStopped(tx, work.id);
          const kept = await tx
            .update(batches)
            .set({ records, result: ended })
            .where(eq(batches.id, id))
            .returning({ id: batches.id });
          // Its week was over meanwhile. The next try finds nothing, and clears up
          if (!kept[0]) throw new NotYet();
          if (upload) await forgetUpload(tx, upload.id);
        },
      };
    },
    async stopped(tx, tenant, how, problem, given) {
      const { batch: id } = Refs.parse(given);
      const [batch] = await tx.select().from(batches).where(eq(batches.id, id));
      if (batch && how === 'failed') await failed(tx, tenant, batch, problem ?? 'It could not be finished.');
      await o.store.removeBatch(tenant, id);
    },
  };
};

async function failed(tx: Tx, tenant: Workspace, { id, goalId, uploadId }: Batch, problem: string): Promise<void> {
  await append(tx, tenant, {
    type: 'scores.file',
    text: 'Records that were sent together could not be scored',
    goal: goalId,
    ref: id,
  });
  await tx
    .update(batches)
    .set({ problem: cut(problem, 1000) })
    .where(eq(batches.id, id));
  if (uploadId) await forgetUpload(tx, uploadId);
}

async function readFile(
  o: WithEngine,
  work: Work,
  a: { id: string; state: State; columns: ColumnPlan[]; upload: Awaited<ReturnType<typeof mine>> },
): Promise<Read> {
  const { tenant } = work;
  const { map } = a.state;
  const { table, columns, ...how } = match(a.state, a.columns, await lookOf(o, tenant, a.upload));
  await o.store.remove(tenant, fileOf(a.id, 'records.jsonl'));
  // What nothing looks at would only take up room
  const read = new Set<string | null>([
    ...[map.id, map.name, map.owner, ...map.joins.map((j) => j.main)],
    ...lookedAt(map, a.state.recipe),
  ]);
  const { found, refused } = RecordsResult.parse(
    await askReader(
      o,
      work,
      {
        do: 'records',
        file: await o.store.pass(tenant, { kind: 'upload', upload: a.upload.id }, HOUR),
        choices: a.upload.choices,
        table,
        columns: columns.filter((c) => read.has(c.name)),
        key: map.id,
        unmatched: map.joins.map((j) => j.table),
        records: await o.store.passToWrite(tenant, fileOf(a.id, 'records.jsonl'), HOUR),
      },
      (percent) => work.progress(percent * 0.3, 'Reading the file'),
    ),
  );
  if (!found) return { refused: refused ?? { title: 'This file could not be read', text: 'Export it again.' } };
  return { ...how, skipped: found.skipped, skipped_rows: found.skipped_rows };
}

/**
 * Says about each that was erased only that, and forgets everything else that was sent about it (FR-153). The same for one
 * way too many to write an ID.
 */
async function withoutRefused(o: WithEngine, tenant: Workspace, id: string, { map, goal: { question } }: State) {
  const erased = await o.db.withTenant(tenant, (tx) =>
    erasedIn(tx, o.vault, tenant, { table: map.main, column: map.id }),
  );
  const item = fileOf(id, 'records.jsonl');
  const refused = () => {
    const isTooMany = tooManyWays();
    return ({ id: record }: SentLine) => {
      if (record === null) return undefined;
      const how = erased?.(record);
      return how ? wasErased(map.id, question.noun, how) : isTooMany(record) ? writtenTooOften(map.id) : undefined;
    };
  };
  const all = () => linesOf(o.store.read(tenant, item), true);
  let some = false;
  const isOne = refused();
  for await (const { line } of all()) some ||= isOne(JSON.parse(line)) !== undefined;
  if (!some) return;
  async function* left() {
    const why = refused();
    for await (const { line } of all()) {
      const sent: SentLine = JSON.parse(line);
      const problem = why(sent);
      const said = problem && { row: sent.row, id: null, problems: [problem] };
      yield Buffer.from(`${said ? JSON.stringify(said) : line}\n`);
    }
  }
  await o.store.write(tenant, item, left(), { replace: true });
}

/** What Companies House has answered so far about any of them. Nobody waits for more, as when one is scored. */
async function companiesOf(o: Pick<WithEngine, 'db' | 'store'>, tenant: Workspace, id: string, column?: string) {
  if (column === undefined) return {};
  const rows = new Map<string, number[]>();
  for await (const { line } of linesOf(o.store.read(tenant, fileOf(id, 'records.jsonl')), true)) {
    const { row, one }: SentLine = JSON.parse(line);
    const own = String(one?.record[column] ?? '').trim();
    if (own.length > 40 || !companyNumber(own)) continue;
    const its = rows.get(own);
    if (its) its.push(row);
    else rows.set(own, [row]);
  }
  const companies = await o.db.withTenant(tenant, (tx) => companyFacts(tx, rows.keys()));
  for (const { number } of companies ?? []) rows.delete(number);
  return {
    ...(companies ? { companies } : {}),
    ...(rows.size > 0 ? { besides: { said: noCompany(column), rows: [...rows.values()].flat() } } : {}),
  };
}

// The mark at the start tells Excel that the letters are UTF-8
const HEAD =
  '\ufeffrow,record_id,name,probability,band,value_at_risk,main_reasons_in_points,model_version,model_tested,worked_out_as_of,to_know,not_scored_because';
/** All of them for a spreadsheet, a few thousand at a time. What is said about all is counted on the way. */
export async function* asCsv(all: AsyncIterable<Row[]>, ended: Ended): AsyncGenerator<Buffer> {
  yield Buffer.from(HEAD);
  const which = [ended.version, ended.tested ? 'yes' : 'no', ended.day];
  for await (const rows of all) {
    const lines = rows.map((given) => {
      const { row, id, name, problems, score, warnings } = answerIn(ended, given);
      const told = (all: Warning[]) =>
        cell(all.map((p) => (p.field ? `${p.field}: ${p.message}` : p.message)).join(' '));
      const own = [row, cell(id ?? ''), cell(name ?? '')];
      if (!score) {
        if (ended.wrong.length < SHOWN) ended.wrong.push({ row, id, problems });
        return [...own, '', '', '', '', ...which, '', told(problems)].join(',');
      }
      const { chance, band, value } = score;
      const reasons = shortReasons(reasonsIn(ended.facts, given)).map((r) => reason(ended.facts, r));
      if (band === 'high') ended.risky++;
      if (ended.riskiest.length < SHOWN || chance > (ended.riskiest.at(-1)?.chance ?? 0)) {
        ended.riskiest.push({ row, id: id ?? '', name: name && cut(name, 400), chance, band, reasons });
        ended.riskiest.sort((a, b) => b.chance - a.chance).splice(SHOWN);
      }
      const amount = value?.toFixed(2) ?? '';
      return [...own, chance.toFixed(4), band, amount, cell(inWords(reasons)), ...which, told(warnings), ''].join(',');
    });
    yield Buffer.from(`\r\n${lines.join('\r\n')}`);
  }
}

/** Whatever was sent together goes after a week. */
export async function tidyBatches(o: { db: Db } & Pick<WithEngine, 'store'>, signal: AbortSignal): Promise<void> {
  const failed: unknown[] = [];
  const due = await o.db.withoutTenant((tx) =>
    tx.execute<{ org_id: string; workspace_id: string }>(sql`select * from churngrid.batches_over(100)`),
  );
  for (const { org_id: orgId, workspace_id: workspaceId } of due) {
    const actor = { kind: 'system', id: 'worker', route: 'Schedule', address: null } as const;
    const tenant = { orgId, workspaceId, actor };
    const old = await o.db.withTenant(tenant, (tx) =>
      tx.select().from(batches).where(lte(batches.until, sql`now()`)).limit(100),
    );
    for (const { id, goalId: goal } of old) {
      if (signal.aborted) return;
      // One that storage does not let go must not keep the others
      await forget(o, tenant, id, (tx) =>
        append(tx, tenant, { type: 'scores.file', text: 'What was sent together was deleted', goal, ref: id }),
      ).catch((error) => failed.push(error));
    }
  }
  if (failed.length > 0) throw failed[0];
}
