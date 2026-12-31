import { isDeepStrictEqual } from 'node:util';
import { type ColumnType, Fault, type PublicAnswer, type Row, type Value } from '@churngrid/contract';
import { and, type Db, desc, eq, inArray, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { mapsOf } from '@churngrid/settings';
import { blockedIn, erasedIn, hashOf, howMuchLater, meansOne, sendLater, tidyId } from '@churngrid/sources';
import type { Vault } from '@churngrid/vault';
import type { Workspace } from './parts.ts';
import { apart, newest } from './tables.ts';

const { ledgerEntries, recordChanges, runs, scores, sourceTables } = schema;
/** All of them go to the engine with every scoring run. */
const [MOST_RECORDS, MOST_SIZE] = [5000, 8_000_000];
/** New ones can stay for long, so half is for changes to those that a source has. */
const NEW = 0.5;
/** Of one record, in bytes, with what was sent about it before. */
const LARGEST = 40_000;

/** What other systems say about records before a copy does (13.1 in the plan). */
export class Records {
  readonly #db: Db;
  readonly #vault: Vault;
  readonly #sent: (tx: Tx, tenant: Workspace) => Promise<void>;
  /** `sent` is for whoever has to look something up about what was sent. */
  constructor({ db, vault }: { db: Db; vault: Vault }, sent: (tx: Tx, tenant: Workspace) => Promise<void>) {
    this.#db = db;
    this.#vault = vault;
    this.#sent = sent;
  }

  async put(
    tenant: Workspace,
    { table: name, id, record }: { table: string; id: string; record: Row },
  ): Promise<PublicAnswer<'PUT /tables/{table}/records/{id}'>> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { table, key, noun, nouns, goals } = await tableCalled(tx, name);
      const { given, errors } = valuesOf(table.columns, key, id, record);
      if (errors.length > 0)
        throw new Fault('the-record-has-problems', 'Fix the fields listed and send it again.', { errors });
      if (Object.keys(given).length === 1)
        throw new Fault('the-record-has-problems', 'Send at least one column besides the ID.');
      await this.#notErased(tx, tenant, table.id, noun, given);
      // Everyone who was scored takes a moment to read, so that is done before others have to wait
      const last = await lastRuns(tx, goals);
      const before = await scoredAs(tx, last, id);
      const its = await waitingFor(tx, table.id, id);
      const added = its ? its.fresh : !before.known && !(await everScored(tx, goals, id));
      // The trail comes first, where one waits for the other, so that no two find the last place, or are one record written in two ways
      await append(tx, tenant, {
        type: 'record.sent',
        text: `One ${noun} sent by another system`,
        ref: id,
        // Later an erasure asks whether this was a record of the source, or one that only another system had
        detail: { table: table.id, fresh: added },
      });
      const now = await lastRuns(tx, goals);
      const { known, alike } = isDeepStrictEqual(now, last) ? before : await scoredAs(tx, now, id);
      if (!known) {
        const erased = await erasedIn(tx, this.#vault, tenant, { table: table.id, column: key });
        await oneWriting(tx, table.id, id, alike, erased?.(id, 'near') ? noun : undefined);
      }
      const fresh = !known && !(await everScored(tx, goals, id));
      const sent = await sendLater(tx, tenant, { table: table.id, key, record: id, given, fresh });
      if (sent.size > LARGEST)
        throw new Fault(
          'the-record-has-problems',
          `Too much was sent about this ${noun}. There is room for ${LARGEST / 1000} KB until a copy has it.`,
        );
      if (sent.fresh && isFull(await howMuchLater(tx, table.id, true), NEW))
        throw new Fault(
          'not-allowed',
          `There is no room for more new ${nouns}. They wait until a copy of “${table.name}” has them.`,
        );
      if (isFull(await howMuchLater(tx, table.id)))
        throw new Fault(
          'not-allowed',
          `There is no room for more until “${table.name}” is copied again. Press “Sync now” on its source, or upload a newer file.`,
        );
      await this.#sent(tx, tenant);
      return { table: table.name, record_id: id, at: sent.at.toISOString(), new: !known };
    });
  }

  /** The next copy would leave this row out, so it is not taken before that either (FR-153). */
  async #notErased(tx: Tx, tenant: Workspace, id: string, noun: string, given: Row): Promise<void> {
    const [table] = await tx.select().from(sourceTables).where(eq(sourceTables.id, id));
    const blocked = table && (await blockedIn(tx, this.#vault, tenant, table));
    if (!blocked) return;
    const key = Buffer.from(blocked.key, 'base64');
    const hit = blocked.columns.find((c) => meansOne(given, [c], (value) => hashOf(key, value).toString('hex')));
    if (hit) throw wasErased(hit.column, noun);
  }
}
const wasErased = (field: string, noun: string) =>
  new Fault('the-record-has-problems', 'This was erased here, so nothing about it is taken.', {
    errors: [{ field, message: `The ${noun} that this ID belongs to was erased here.` }],
  });
/** It can be the same one, or another one that the source tells apart by it. Only a scoring run can say so. */
const nearlyErased = (noun: string) =>
  new Fault(
    'the-record-has-problems',
    'One with nearly the same ID was erased here, so nothing about this one is taken.',
    {
      errors: [
        {
          field: 'id',
          message: `If this is another ${noun}, send it again once a scoring run has it by this very ID.`,
        },
      ],
    },
  );

const isFull = ({ records, size }: { records: number; size: number }, share = 1) =>
  records > MOST_RECORDS * share || size > MOST_SIZE * share;

/** A table by its name or ID, if each of its rows is a record of a question. */
async function tableCalled(tx: Tx, name: string) {
  const all = await newest(tx);
  const names = apart(all.map(({ table: { id, label }, source }) => ({ id, label, source: source.name })));
  const maps = await mapsOf(tx);
  const known = all.flatMap(({ table: { id }, columns }) => {
    const its = maps.flatMap(({ goal, saved }) => (saved?.main === id ? [{ key: saved.id, goal }] : []));
    const [first] = its;
    if (!first) return [];
    const table = { id, name: names.get(id) ?? '', columns };
    const { noun, nouns } = first.goal.question;
    const same = its.every(({ key }) => key === first.key);
    return [{ table, key: first.key, same, goals: its.map((i) => i.goal.id), noun, nouns }];
  });
  const wanted = name.trim().toLowerCase();
  const found = known.filter(({ table }) => table.id === name || table.name.toLowerCase() === wanted);
  const [first] = found.length > 1 ? found.filter(({ table }) => table.name === name) : found;
  if (first && !first.same)
    throw new Fault(
      'not-allowed',
      'Two questions tell the records of this table by different columns, so none can be sent.',
    );
  if (first) return first;
  throw new Fault(
    'not-found',
    'No question has a main table of this name. Rows of other tables come with the next copy of their source.',
  );
}

/** As much alike as this are all that could be the same, and few others. One place works it out for both. */
export const like = (column: unknown, id: string) => {
  const loose = (of: unknown) => sql`regexp_replace(lower(normalize(${of}, NFKC)), '[^a-z1-9]', '', 'g')`;
  return sql`${loose(column)} = ${loose(sql`${id}::text`)}`;
};
/** The newest run of each question. Its scores never change. */
const lastRuns = (tx: Tx, goals: string[]) =>
  tx
    .selectDistinctOn([runs.goalId], { goal: runs.goalId, run: runs.id })
    .from(runs)
    .where(inArray(runs.goalId, goals))
    .orderBy(runs.goalId, desc(runs.at));
/** Whether somebody with this ID was scored in one of these runs, and if not, whose ID is nearly the same. */
async function scoredAs(tx: Tx, last: Awaited<ReturnType<typeof lastRuns>>, id: string) {
  const ofRun = ({ goal, run }: (typeof last)[number]) => and(eq(scores.goalId, goal), eq(scores.runId, run));
  const some = (where: ReturnType<typeof and>, most: number) =>
    tx.select({ id: scores.recordId }).from(scores).where(where).limit(most);
  const alike: string[] = [];
  for (const run of last) {
    if ((await some(and(ofRun(run), eq(scores.recordId, id)), 1)).length > 0) return { known: true, alike };
    alike.push(...(await some(and(ofRun(run), like(scores.recordId, id)), 1000)).map((r) => r.id));
  }
  return { known: false, alike };
}
/** Also in a run long ago. Whoever was has been in a source, unless another system had sent them then. */
const everScored = async (tx: Tx, goals: string[], id: string) =>
  (
    await tx
      .select({ id: scores.recordId })
      .from(scores)
      .where(and(inArray(scores.goalId, goals), eq(scores.recordId, id)))
      .limit(1)
  ).length > 0;
/**
 * Every way in which other systems have written this ID of this table, by the audit trail and by what still waits. One is
 * `fresh` if no source had it whenever it was sent. What was sent before `since` is not, because nobody can tell any more.
 */
export async function sentAs(
  tx: Tx,
  { table, id, since }: { table: string; id: string; since: Date },
): Promise<{ id: string; fresh: boolean }[]> {
  const { ref, type, detail, at } = ledgerEntries;
  const lately = sql`${at} >= ${since.toISOString()}::timestamptz`;
  const before = await tx
    .select({ id: ref, fresh: sql<boolean>`bool_and(coalesce(${detail} ->> 'fresh', '') = 'true' and ${lately})` })
    .from(ledgerEntries)
    .where(and(eq(type, 'record.sent'), sql`${detail} ->> 'table' = ${table}`, like(ref, id)))
    .groupBy(ref);
  const all = new Map(before.map((r) => [r.id ?? '', r.fresh]));
  for (const one of await alikeWaiting(tx, table, id)) all.set(one.id, one.fresh);
  return [...all].map(([one, fresh]) => ({ id: one, fresh })).filter((one) => tidyId(one.id) === tidyId(id));
}
const alikeWaiting = (tx: Tx, table: string, id: string) =>
  tx
    .select({ id: recordChanges.recordId, fresh: recordChanges.fresh })
    .from(recordChanges)
    .where(and(eq(recordChanges.tableId, table), like(recordChanges.recordId, id)))
    .limit(1000);
const waitingFor = async (tx: Tx, table: string, id: string) =>
  (
    await tx
      .select({ fresh: recordChanges.fresh })
      .from(recordChanges)
      .where(and(eq(recordChanges.tableId, table), eq(recordChanges.recordId, id)))
  )[0];
/**
 * An ID that is only written another way than a known one would become a second record. `erased` is what somebody is
 * called who was erased by such an ID.
 */
async function oneWriting(tx: Tx, table: string, id: string, alike: string[], erased?: string): Promise<void> {
  const others = [...alike, ...(await alikeWaiting(tx, table, id)).map((r) => r.id)];
  if (others.includes(id)) return;
  if (erased) throw nearlyErased(erased);
  if (others.some((other) => tidyId(other) === tidyId(id)))
    throw new Fault('the-record-has-problems', 'Fix the ID and send it again.', {
      errors: [{ field: 'id', message: 'This ID is known, but written another way. Write it as it is in your data.' }],
    });
}

const DAY = /^\d{4}-\d\d-\d\d(?=$|T)/;
/** Values as the reader would keep them, by the names of their columns. Null is unknown. */
export function valuesOf(
  columns: { name: string; type: ColumnType }[],
  key: string,
  id: string,
  record: Row,
): { given: Row; errors: { field: string; message: string }[] } {
  const errors: { field: string; message: string }[] = [];
  const given: Row = {};
  for (const [field, value] of Object.entries(record)) {
    const type = columns.find((c) => c.name === field)?.type;
    if (type === undefined)
      errors.push({
        field,
        message: 'No column of this name is copied. Write it as it is under Data map, with the same capitals.',
      });
    else if (field === key) {
      if (String(value).trim() !== id)
        errors.push({ field, message: 'This is another ID than the one in the address.' });
    } else {
      const kept = valueAs(type, value);
      if ('wrong' in kept) errors.push({ field, message: kept.wrong });
      else given[field] = kept.value;
    }
  }
  // A number has one way to be written
  if (
    columns.find((c) => c.name === key)?.type === 'number' &&
    !(Number.isFinite(Number(id)) && String(Number(id)) === id)
  )
    errors.push({ field: 'id', message: 'The IDs of this table are numbers. Write it without zeros in front.' });
  return { given: { ...given, [key]: id }, errors: errors.slice(0, 50) };
}
function valueAs(type: ColumnType, value: Value): { value: Value } | { wrong: string } {
  if (value === null || (typeof value === 'string' && value.trim() === '')) return { value: null };
  if (type === 'number') return typeof value === 'number' ? { value } : { wrong: 'Enter a number.' };
  if (type === 'yes_no') return typeof value === 'boolean' ? { value } : { wrong: 'Send true or false.' };
  if (type === 'date') {
    const [day] = (typeof value === 'string' && DAY.exec(value.trim())) || [];
    const at = new Date(`${day}T00:00:00Z`);
    // The 30th of February is another day by now
    return day && day >= '1900' && day < '2200' && !Number.isNaN(+at) && at.toISOString().startsWith(day)
      ? { value: day }
      : { wrong: 'Enter a day, such as 2026-12-28.' };
  }
  if (typeof value === 'boolean') return { wrong: 'Enter text.' };
  if (typeof value === 'number' && !Number.isSafeInteger(Math.trunc(value)))
    return { wrong: 'Send this as text. A number this long loses its last digits.' };
  return { value: String(value).trim() };
}
