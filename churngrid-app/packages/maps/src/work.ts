import {
  type DataMap,
  type FilePass,
  type IdMatch,
  MatchResult,
  MOST_NAMES,
  NameGuess,
  type NameMatch,
} from '@churngrid/contract';
import { and, desc, eq, inArray, schema, sql, type Tx } from '@churngrid/db';
import { tell } from '@churngrid/notifications';
import { CannotDo, enqueue, type Handler, type Work } from '@churngrid/queue';
import { goal as goalOf, holdDraft, keepDraft, mapsOf } from '@churngrid/settings';
import { askReader, type Parts } from '@churngrid/sources';
import { z } from 'zod';
import { fit } from './change.ts';
import { clearCounts, countsOf, keepCount, type MainCount, refusalOf, type Want, whatOf } from './counts.ts';
import { anyWaits, overIfNone } from './names.ts';
import type { Workspace } from './parts.ts';
import { dropSame, stateOf } from './state.ts';
import { idColumns, keysOf, nameColumns, suggestJoin } from './suggest.ts';
import { type Copied, newest, tablesNow } from './tables.ts';

const { jobs, nameGuesses } = schema;
const HOUR = 3600;
const KIND = 'match';
/** A hundred thousand names with the records they might be are some tens of megabytes. */
const MOST_BYTES = 128 * 1024 * 1024;
/** Tables in one request to the reader, and joins in one map. */
const MOST_TABLES = 50;
/** Tables to look for a join for: some that a person asked for, or every one that is not joined yet. */
type Find = string[] | 'all';

/** Counts whatever the maps of a question need, and looks for the best way to join the tables in `find`. */
export async function queueMatch(tx: Tx, tenant: Workspace, goalId: string, find: Find = []): Promise<void> {
  // One that has not ended yet looks again at its end whether something is missing
  for (const { find: now } of await working(tx, goalId))
    if (find === 'all' ? now === 'all' : find.every((t) => now !== 'all' && now.includes(t))) return;
  await enqueue(tx, tenant, { kind: KIND, refs: { goal: goalId, find } });
}
const Refs = z.object({ goal: z.string(), find: z.union([z.literal('all'), z.array(z.string())]) });
const Result = z.object({ refused: z.array(z.string()) });

const ofGoal = (goalId: string) => and(eq(jobs.kind, KIND), sql`${jobs.refs} ->> 'goal' = ${goalId}`);
export async function working(tx: Tx, goalId: string): Promise<{ progress: number; find: Find }[]> {
  const rows = await tx
    .select({ progress: jobs.progress, refs: jobs.refs })
    .from(jobs)
    .where(and(ofGoal(goalId), inArray(jobs.status, ['waiting', 'running'])));
  return rows.map(({ progress, refs }) => ({ progress, find: Refs.parse(refs).find }));
}
/** How the last ones ended: tables that could not be joined although somebody asked, and one that went wrong. */
export async function lastEnds(tx: Tx, goalId: string) {
  const last = await tx
    .select({ result: jobs.result, problem: jobs.problem, refs: jobs.refs, status: jobs.status })
    .from(jobs)
    .where(and(ofGoal(goalId), inArray(jobs.status, ['done', 'failed'])))
    .orderBy(desc(jobs.finishedAt))
    .limit(20);
  const failed = last[0]?.status === 'failed' ? last[0] : null;
  return {
    refused: [...new Set(last.flatMap((j) => Result.safeParse(j.result).data?.refused ?? []))],
    failed: failed && { problem: failed.problem, find: Refs.parse(failed.refs).find },
  };
}

/** After a new copy of a source: whatever was counted in its tables is out of date. */
export async function copied(tx: Tx, tenant: Workspace, tables: string[]): Promise<void> {
  for (const { goal, saved, draft } of await mapsOf(tx)) {
    const uses = [saved, draft].some(
      (m) => m && [m.main, ...m.joins.map((j) => j.table)].some((t) => tables.includes(t)),
    );
    // Also when one is at work, because it may have looked at the tables already
    if (uses) await enqueue(tx, tenant, { kind: KIND, refs: { goal: goal.id, find: [] } });
  }
}

const match = (o: Parts): Handler => ({
  async run(work) {
    const { tenant } = work;
    const refs = Refs.parse(work.refs);
    const { goal, find } = refs;
    // A person who asks for a table gets a poorer match than ChurnGrid would suggest
    const asked = find !== 'all';
    const tables = await tablesNow(o, tenant);
    const { map, missing, saved, more } = await o.db.withTenant(tenant, async (tx) => {
      const { map, version } = await stateOf(tx, goal, tables);
      const missing = map ? (await countsOf(tx, map, tables)).missing : [];
      // What is in use goes on beside a draft that joins something in another way, and so do its new names
      const saved = version && fit(version.body.map, tables);
      const more = saved ? (await countsOf(tx, saved, tables)).missing : [];
      return { map, missing, saved, more: more.filter((m) => !missing.some((w) => w.what.equals(m.what))) };
    });
    // It was discarded in the meantime
    if (!map) return { result: { refused: [] }, save: (tx) => clearCounts(tx, tables) };
    const others = tables.filter(
      (t) => t.id !== map.main && (find === 'all' || find.includes(t.id)) && !map.joins.some((j) => j.table === t.id),
    );
    const uses = (m: DataMap | null, id: string) => m?.main === id || m?.joins.some((j) => j.table === id);
    const used = tables.filter((t) => uses(map, t.id) || (more.length > 0 && uses(saved, t.id)) || others.includes(t));
    const counted = await count(o, work, map, tables, missing, others);
    const beside = saved && more.length > 0 ? (await count(o, work, saved, tables, more, [])).done : [];
    return {
      result: { refused: asked ? counted.refused : [] },
      save: async (tx) => {
        await holdDraft(tx, goal, 'map');
        // Something was copied while this was counting, so it is about rows of before
        const today = new Map((await newest(tx)).map(({ table, kept }) => [table.id, kept.fingerprint]));
        if (used.some((t) => today.get(t.id) !== t.fingerprint))
          return void (await enqueue(tx, tenant, { kind: KIND, refs }));
        const fresh: Fresh[] = [];
        for (const { of, want, result, guesses } of [...counted.done, ...beside]) {
          await keepCount(tx, tenant, of, want, result);
          if (guesses) fresh.push({ want, names: await keepGuesses(tx, tenant, want.what, guesses) });
        }
        const now = await stateOf(tx, goal, tables);
        await tellOfNames(tx, tenant, fresh);
        const joins = others.flatMap((t) => suggestJoin(t, counted.found(t.id), asked) ?? []);
        if (now.map && (asked || now.draft)) {
          const { main, id, name } = now.map;
          const same = main === map.main && id === map.id && name === map.name;
          const free = joins
            .filter((j) => !now.map?.joins.some((known) => known.table === j.table))
            .slice(0, MOST_TABLES - now.map.joins.length);
          if (!same) await enqueue(tx, tenant, { kind: KIND, refs });
          else if (free.length > 0) {
            now.map = { ...now.map, joins: [...now.map.joins, ...free] };
            await keepDraft(tx, tenant, goal, 'map', { map: now.map, names: null });
          }
        }
        if (now.map && (await countsOf(tx, now.map, tables)).missing.length > 0)
          await enqueue(tx, tenant, { kind: KIND, refs: { goal, find: [] } });
        // What was suggested again can turn out to be what is saved already
        else await dropSame(tx, await goalOf(tx, goal), tables);
        await clearCounts(tx, tables);
      },
    };
  },
});

interface Done {
  /** The map that wants it. */
  of: DataMap;
  want: Want;
  result: MainCount | IdMatch | NameMatch;
  /** A line of JSON for each name, or nothing. They can be many, so they are only read when they are kept. */
  guesses: Buffer | null;
}
async function count(o: Parts, work: Work, map: DataMap, tables: Copied[], missing: Want[], find: Copied[]) {
  const { tenant } = work;
  const main = tables.find((t) => t.id === map.main);
  if (!main) throw new CannotDo('The main table is no longer here.');
  const done: Done[] = [];
  const passes = async ({ place }: Copied): Promise<FilePass[]> =>
    Promise.all(
      place.parts.map(({ snapshot }, part) =>
        o.store.pass(tenant, { kind: 'snapshot', snapshot, table: place.table, part }, HOUR),
      ),
    );
  const joined = missing.flatMap(({ join }) => join ?? []);
  // Each join is counted with the column that was chosen for it, so those with another one are asked for apart
  const keys = [...new Set(joined.map((j) => (j.by === 'id' ? j.main : map.id)))];
  const groups = Array.from({ length: Math.ceil(find.length / MOST_TABLES) }, (_, i) =>
    find.slice(i * MOST_TABLES, (i + 1) * MOST_TABLES),
  );
  const asks = [
    ...groups.map((group) => ({ keys: keysOf(main, map), joins: [], find: group })),
    ...keys.map((key) => ({
      keys: [key],
      joins: joined.filter((j) => (j.by === 'id' ? j.main : map.id) === key),
      find: [],
    })),
  ];
  if (asks.length === 0 && missing.length > 0) asks.push({ keys: [map.id], joins: [], find: [] });
  const found: MatchResult['tables'] = [];
  for (const [i, ask] of asks.entries()) {
    const files = ask.joins.map((_, n) => ({ kind: 'names', job: work.id, number: n }) as const);
    // What an earlier try may have left behind
    for (const file of files) await o.store.remove(tenant, file);
    try {
      const parts = await Promise.all(
        [...ask.joins.map((j) => tables.find((t) => t.id === j.table) as Copied), ...ask.find].map(passes),
      );
      const { main: rows, tables: results } = MatchResult.parse(
        await askReader(
          o,
          work,
          {
            do: 'match',
            main: {
              parts: await passes(main),
              id: map.id,
              name: map.name,
              keys: ask.keys,
              outcome: map.outcome.kind === 'yes_no' ? map.outcome.column : null,
            },
            tables: [
              ...(await Promise.all(
                ask.joins.map(async (j, n) => ({
                  table: j.table,
                  parts: parts[n],
                  ids: j.by === 'id' ? [j.column] : [],
                  names: j.by === 'name' ? [j.column] : [],
                  guesses: j.by === 'name' && files[n] ? await o.store.passToWrite(tenant, files[n], HOUR) : null,
                })),
              )),
              ...ask.find.map((t, n) => ({
                table: t.id,
                parts: parts[ask.joins.length + n],
                ids: idColumns(t),
                names: map.name ? nameColumns(t) : [],
                guesses: null,
              })),
            ],
          },
          (percent) => work.progress((100 * i + percent) / asks.length),
        ),
      );
      const whole = missing.find((w) => !w.join);
      if (whole && i === 0) done.push({ of: map, want: whole, result: rows, guesses: null });
      for (const [n, join] of ask.joins.entries()) {
        const want = missing.find((w) => w.join === join);
        const result = results[n]?.[join.by];
        if (!want || !result) throw new Error('A table was not counted');
        const named = 'names' in result && result.names > 0 && result.names <= MOST_NAMES && files[n];
        const guesses = named ? await o.store.readAll(tenant, named, MOST_BYTES) : null;
        done.push({ of: map, want, result, guesses });
      }
      if (ask.find.length > 0) found.push(...results);
    } finally {
      for (const file of files) await o.store.remove(tenant, file);
    }
  }
  const foundFor = (table: string) => found.find((f) => f.table === table) ?? { id: null, name: null };
  return {
    done,
    found: foundFor,
    refused: find.filter((t) => !suggestJoin(t, foundFor(t.id), true)).map((t) => refusalOf(map, main, t)),
  };
}

interface Fresh {
  want: Want;
  names: string[];
}
/**
 * Only about joins that are in use. In a draft, somebody is looking at the names already (FR-116). Names are kept once for
 * every question that joins the same table in the same way, and each question decides about them for itself.
 */
async function tellOfNames(tx: Tx, tenant: Workspace, all: Fresh[]) {
  if (all.length === 0) return;
  for (const { goal, saved } of await mapsOf(tx))
    for (const { want, names } of all) {
      const join = saved?.joins.find((j) => j.on && whatOf(saved, j).equals(want.what));
      if (!saved || !join) continue;
      if (await anyWaits(tx, goal.id, saved, join, names))
        await tell(tx, tenant, { kind: 'names.waiting', ref: join.table, goal: goal.id });
      else await overIfNone(tx, goal.id, saved, join.table);
    }
}
/** Gives the names that were not there before, or were like no record then and so waited for nobody. */
async function keepGuesses(tx: Tx, { orgId, workspaceId }: Workspace, what: Buffer, lines: Buffer): Promise<string[]> {
  const before = await tx
    .delete(nameGuesses)
    .where(eq(nameGuesses.what, what))
    .returning({ name: nameGuesses.name, close: nameGuesses.close });
  const known = new Set(before.filter((b) => b.close !== 'none').map((b) => b.name));
  const fresh: string[] = [];
  let position = 0;
  let some: (typeof nameGuesses.$inferInsert)[] = [];
  for (let from = 0; from < lines.length; ) {
    const end = lines.indexOf(10, from);
    const guess = NameGuess.parse(JSON.parse(lines.toString('utf8', from, end)));
    some.push({ orgId, workspaceId, what, position: position++, ...guess });
    if (!known.has(guess.name)) fresh.push(guess.name);
    from = end + 1;
    if (some.length === 5000 || from >= lines.length) {
      await tx.insert(nameGuesses).values(some);
      some = [];
    }
  }
  return fresh;
}

/** For the worker, beside the handlers of sources. */
export const matching = (o: Parts): Record<string, Handler> => ({ [KIND]: match(o) });
