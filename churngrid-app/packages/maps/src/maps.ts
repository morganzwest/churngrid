import { type DataMap, Fault, type Join, MOST_NAMES, type Question } from '@churngrid/contract';
import { eq, schema, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import {
  type Difference,
  dropDraft,
  type Goal,
  goal,
  type Head,
  heads,
  holdDraft,
  keepDraft,
  type Line,
  live,
  type Seen,
  save,
  seenDraft,
  version,
} from '@churngrid/settings';
import type { Copies, Parts } from '@churngrid/sources';
import { apply, type Change, DoesNotFit, fit, lost, NotThere } from './change.ts';
import { aboutOf, type Counts, countsOf, refusalOf, withSingle } from './counts.ts';
import {
  approvedIn,
  approveSame,
  countNames,
  countOthers,
  countSame,
  decide,
  discardNames,
  dropOthers,
  guessOf,
  listNames,
  type NameCounts,
  type NameRow,
  type NameState,
  namesFingerprint,
  overIfNone,
  restoreNames,
  saveNames,
  undo,
} from './names.ts';
import type { Workspace } from './parts.ts';
import { changedIn, dropSame, OTHER_NAMES, stateOf } from './state.ts';
import { type Column, keysOf, suggestMain, suggestMap, suggestUse } from './suggest.ts';
import { type Copied, cleared, labels, tablesNow } from './tables.ts';
import { differences, inWords } from './words.ts';
import { lastEnds, queueMatch, working } from './work.ts';

const { sourceTables } = schema;

export interface MapPage {
  goal: Goal;
  tables: { id: string; label: string; source: string; rows: number; columns: Column[] }[];
  version: Pick<Head, 'number' | 'note' | 'person' | 'at'> | null;
  map: DataMap | null;
  /** There was one, and its main table has gone. */
  gone: boolean;
  draft: { person: string; at: Date } | null;
  /** What is different from the version in use. Without a draft, the tables themselves have changed. */
  changed: Difference[];
  /** Decisions about names that were made for another ID or another column. Saving the map leaves them out. */
  others: number;
  /** By the name of the field, or the ID of a joined table. */
  problems: Record<string, string>;
  main: {
    /** Rows, and different IDs. Null while they are counted. */
    records: number | null;
    /** Records for which it happened. */
    happened: number | null;
    /** Columns of the main table that a join can use. */
    keys: string[];
    examples: Record<string, string[]>;
    /** Columns that are used although they are filled in afterwards. */
    against: string[];
  } | null;
  joins: Record<string, JoinCount>;
  /** Null when nothing is being counted. `finding` are the tables it looks for a join for. */
  working: { progress: number; finding: string[] } | null;
  /** Tables that somebody asked for lately, and nothing in them fits. */
  refused: string[];
  /** What went wrong the last time, while something is still missing. */
  problem: string | null;
}
export interface JoinCount {
  /** Null while it is counted. */
  counted: {
    rows: number;
    found: number;
    single: boolean;
    tidied: number;
    shared: number;
    clash: number;
    names: NameCounts | null;
  } | null;
}

type Saved = (tx: Tx, tenant: Workspace, goalId: string) => Promise<void>;
/** Everything the console asks about data maps (FR-49 to FR-53, FR-102, FR-113 to FR-117). */
export class Maps {
  readonly #o: Pick<Parts, 'db' | 'store'>;
  readonly #copies: Copies;
  readonly #saved: Saved;
  /** `saved` is told in the same transaction that a question has another map now. */
  constructor(o: Pick<Parts, 'db' | 'store'>, copies: Copies, saved: Saved) {
    this.#o = o;
    this.#copies = copies;
    this.#saved = saved;
  }

  async page(tenant: Workspace, goalId?: string | undefined): Promise<MapPage> {
    const tables = await tablesNow(this.#o, tenant);
    const read = async (tx: Tx) => {
      const question = await goal(tx, goalId);
      const jobs = await working(tx, question.id);
      const state = await stateOf(tx, question.id, tables);
      const { map } = state;
      const counts = map && (await countsOf(tx, map, tables));
      const names = new Map<string, NameCounts>();
      for (const join of map?.joins ?? [])
        if (counts?.joins.has(join.table) && join.by === 'name')
          names.set(join.table, await countNames(tx, question.id, map as DataMap, join));
      const free = tables.filter((t) => t.id !== map?.main && !map?.joins.some((j) => j.table === t.id));
      return {
        question,
        state,
        counts,
        names,
        changed: await changedIn(tx, question, state),
        others: map ? await countOthers(tx, question.id, map) : 0,
        working: jobs[0]
          ? {
              progress: Math.max(...jobs.map((j) => j.progress)),
              finding: jobs.flatMap((j) => (j.find === 'all' ? free.map((t) => t.id) : j.find)),
            }
          : null,
        ends: await lastEnds(tx, question.id),
      };
    };
    // If the count ended half way through, the page would say that nothing was counted and nothing is coming
    const page = await this.#o.db.withTenant(tenant, read, { oneMoment: true });
    const { question, state, counts, names, ends } = page;
    const { map, version, draft, gone } = state;
    const main = map && tables.find((t) => t.id === map.main);
    const some = main ? await this.#copies.some(tenant, main.place, 50) : [];
    return {
      goal: question,
      tables: tables.map(({ id, label, source, rows, columns }) => ({ id, label, source: source.name, rows, columns })),
      version: version && {
        number: version.number,
        note: version.note,
        person: version.person,
        at: version.at,
      },
      map,
      gone,
      draft: draft && { person: draft.person, at: draft.changedAt },
      changed: page.changed,
      others: page.others,
      problems: map && counts ? problemsOf(map, tables, counts, question.question) : {},
      main:
        map && main
          ? {
              records: counts?.main?.records ?? null,
              happened: happened(map, main, counts),
              keys: keysOf(main, map),
              examples: Object.fromEntries(main.columns.map((c) => [c.name, examples(some.map((r) => r[c.name]))])),
              against: map.columns.flatMap((c) => {
                const column = main.columns.find((k) => k.name === c.name);
                return c.use === 'use' && column && suggestUse(column, map, main.rows) === 'after' ? [c.name] : [];
              }),
            }
          : null,
      joins: Object.fromEntries(
        (map?.joins ?? []).map((j) => {
          const count = counts?.joins.get(j.table);
          if (!count) return [j.table, { counted: null }];
          const by = 'id' in count ? count.id : { ...count.name, tidied: 0, shared: 0, clash: 0 };
          const { rows, single, tidied, shared, clash } = by;
          const known = names.get(j.table) ?? null;
          // By name only what somebody has approved counts
          return [
            j.table,
            { counted: { rows, found: known ? known.found : by.found, single, tidied, shared, clash, names: known } },
          ];
        }),
      ),
      working: page.working,
      refused:
        map && main
          ? tables
              .filter((t) => !map.joins.some((j) => j.table === t.id) && ends.refused.includes(refusalOf(map, main, t)))
              .map((t) => t.id)
          : [],
      problem:
        !page.working && counts && (counts.missing.length > 0 || ends.failed)
          ? (ends.failed?.problem ?? 'It stopped half way.')
          : null,
    };
  }

  /** A whole new suggestion, for the main table that somebody chose or the likeliest one (FR-49). */
  async suggest(tenant: Workspace, form: { goal: string; main?: string | undefined } & Seen): Promise<void> {
    const tables = await tablesNow(this.#o, tenant);
    await this.#edit(tenant, form, tables, (before, question) => {
      const main = form.main ? tables.find((t) => t.id === form.main) : suggestMain(tables, before?.main);
      if (!main || main.columns.length === 0)
        throw new Fault('not-allowed', 'There is no table to map yet. Add a source first.');
      const next = suggestMap(main, question);
      // What was joined to the same records stays as somebody left it
      const same = before && before.main === next.main && before.id === next.id && before.name === next.name;
      return { map: { ...next, joins: same ? before.joins : [] }, find: true };
    });
  }

  async change(tenant: Workspace, form: { goal: string; change: Change }): Promise<void> {
    const tables = await tablesNow(this.#o, tenant);
    await this.#edit(tenant, form, tables, (before, question) => {
      if (!before) throw nothing();
      try {
        return { map: apply(before, form.change, tables, question), find: false };
      } catch (error) {
        if (error instanceof DoesNotFit) throw new Fault('not-allowed', error.message);
        throw error instanceof NotThere ? nothing() : error;
      }
    });
  }

  /** Joins one more table, if anything in it fits. If not, nothing at all changes. */
  async join(tenant: Workspace, form: { goal: string; table: string }): Promise<void> {
    const tables = await tablesNow(this.#o, tenant);
    await this.#in(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const { map } = await stateOf(tx, id, tables);
      const free = map && map.main !== form.table && !map.joins.some((j) => j.table === form.table);
      if (!free || !tables.some((t) => t.id === form.table)) throw nothing();
      await queueMatch(tx, tenant, id, [form.table]);
    });
  }
  /** Whatever went wrong the last time, once more. */
  async count(tenant: Workspace, form: { goal: string }): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      await queueMatch(tx, tenant, id, (await lastEnds(tx, id)).failed?.find);
    });
  }

  async discard(tenant: Workspace, form: { goal: string } & Seen): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      await hold(tx, id, form);
      await dropDraft(tx, id, 'map');
      await discardNames(tx, id);
      await queueMatch(tx, tenant, id);
    });
  }

  /** The draft becomes the next version (FR-53). */
  async save(tenant: Workspace, form: { goal: string; note: string } & Seen): Promise<{ number: number }> {
    const tables = await tablesNow(this.#o, tenant);
    return this.#in(tenant, async (tx) => {
      const question = await goal(tx, form.goal);
      const { id } = question;
      await hold(tx, id, form);
      const state = await stateOf(tx, id, tables);
      const { map } = state;
      if (!map) throw nothing();
      const counts = await countsOf(tx, map, tables);
      const [problem] = Object.values(problemsOf(map, tables, counts, question.question));
      if (problem) throw new Fault('not-allowed', `This cannot be saved yet. ${problem}`);
      if (counts.missing.length > 0)
        throw new Fault('not-allowed', 'ChurnGrid is still counting the matches. Save it in a moment.');
      if (state.version && (await changedIn(tx, question, state)).length === 0)
        throw new Fault('not-allowed', 'Nothing has changed since the last version.');
      return this.#keep(tx, tenant, id, map, form.note);
    });
  }

  async #keep(tx: Tx, tenant: Workspace, id: string, map: DataMap, note: string, from?: number) {
    await dropOthers(tx, id, map);
    const before = (await live(tx, id, 'map'))?.body.map;
    const names = await namesFingerprint(tx, id, map);
    const number = await save(tx, tenant, id, 'map', {
      body: { map, names },
      note,
      ...(from ? { detail: { from } } : {}),
    });
    const { approved, refused, ended } = await saveNames(tx, id, number);
    if (approved + refused + ended > 0)
      await append(tx, tenant, {
        type: 'map.names',
        text: `Names decided for data map v${number}: ${approved} approved, ${refused} not a match, ${ended} taken back`,
        goal: id,
        ref: `map v${number}`,
        detail: { approved, refused, ended },
      });
    for (const table of new Set([before, map].flatMap((m) => m?.joins ?? []).map((j) => j.table)))
      await overIfNone(tx, id, map, table);
    // The next copy of each table is split up by the column that says which record a row belongs to
    for (const [table, key] of [[map.main, map.id], ...map.joins.map((j) => [j.table, j.column])] as [string, string][])
      await tx.update(sourceTables).set({ key }).where(eq(sourceTables.id, table));
    await dropDraft(tx, id, 'map');
    await queueMatch(tx, tenant, id);
    await this.#saved(tx, tenant, id);
    return { number };
  }

  async versions(tenant: Workspace, goalId?: string): Promise<{ versions: Omit<Head, 'fingerprint'>[] }> {
    return this.#in(tenant, async (tx) => {
      const all = await heads(tx, (await goal(tx, goalId)).id, 'map');
      return { versions: all.map(({ fingerprint: _, ...head }) => head) };
    });
  }
  /** One version in plain words, and what is different from another (FR-102). */
  async version(
    tenant: Workspace,
    form: { goal?: string | undefined; number: number; against?: number | undefined },
  ): Promise<Head & { lines: Line[]; differences: Difference[] }> {
    return this.#in(tenant, async (tx) => {
      const { id, question } = await goal(tx, form.goal);
      const [known, gone] = [await labels(tx), await cleared(tx)];
      const read = async (number: number) => {
        const found = await version(tx, id, 'map', number);
        if (!found) throw nothing();
        const { map } = found.body;
        const approved = await approvedIn(tx, id, map, number);
        for (const { table } of map.joins) if (gone.has(table) || gone.has(map.main)) approved.delete(table);
        return { ...found, lines: inWords(map, question, known, approved) };
      };
      const { body, mapNumber: _, lines, ...head } = await read(form.number);
      const other = form.against === undefined ? null : await read(form.against);
      const changed = other ? differences(other.lines, lines) : [];
      const names = other && changed.length === 0 && other.body.names !== body.names;
      return { ...head, lines, differences: names ? [OTHER_NAMES] : changed };
    });
  }
  /**
   * The contents of an old version once more, as a new one. A draft that is open goes with it. If its rows have to be
   * counted first it becomes the draft, because nobody can say yet whether its joins still fit, and there is no number.
   */
  async restore(tenant: Workspace, form: { goal: string; number: number } & Seen): Promise<{ number: number | null }> {
    const tables = await tablesNow(this.#o, tenant);
    return this.#in(tenant, async (tx) => {
      const { id, question } = await goal(tx, form.goal);
      await hold(tx, id, form);
      const [old, last] = [await version(tx, id, 'map', form.number), await live(tx, id, 'map')];
      if (!old || !last) throw nothing();
      if (old.number === last.number) throw new Fault('not-allowed', 'This version is the one in use.');
      const known = await labels(tx);
      const gone = lost(old.body.map, tables).map(({ table, column }) =>
        column ? `“${column}” in “${known.get(table)}”` : `“${known.get(table)}”`,
      );
      const fits = fit(old.body.map, tables);
      if (!fits || gone.length > 0) throw new Fault('not-allowed', `This version needs ${noLonger(gone)}`);
      const counts = await countsOf(tx, fits, tables);
      const map = withSingle(fits, counts);
      const [problem] = Object.values(problemsOf(map, tables, counts, question));
      if (problem) throw new Fault('not-allowed', `This version does not fit the tables of today. ${problem}`);
      await restoreNames(tx, id, old.number);
      if (counts.missing.length > 0) {
        await keepDraft(tx, tenant, id, 'map', { map, names: null });
        await queueMatch(tx, tenant, id);
        return { number: null };
      }
      return this.#keep(tx, tenant, id, map, `Restored from v${old.number}`, old.number);
    });
  }

  /** One page of the names in a joined table (FR-115). */
  async names(
    tenant: Workspace,
    form: { goal?: string | undefined; table: string; state: NameState; page: number; search?: string | undefined },
  ): Promise<NamesPage> {
    const tables = await tablesNow(this.#o, tenant);
    const found = await this.#in(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const { map } = await stateOf(tx, id, tables);
      const join = joinOf(map, form.table);
      return {
        map: map as DataMap,
        about: aboutOf(map as DataMap, join).toString('hex'),
        counts: await countNames(tx, id, map as DataMap, join),
        same: await countSame(tx, id, map as DataMap, join),
        ...(await listNames(tx, id, map as DataMap, join, form)),
      };
    });
    const linked = found.names.flatMap(({ link, records }) =>
      link?.record && !records.some((r) => r.id === link.record) ? [link.record] : [],
    );
    // Linked by hand to a record that was never suggested, so its name is not known here
    const others = await this.#records(tenant, found.map, tables, linked);
    return {
      about: found.about,
      counts: found.counts,
      same: found.same,
      total: found.total,
      names: found.names.map((n) => ({
        ...n,
        record: n.records.find((r) => r.id === n.link?.record)?.name ?? others.get(n.link?.record ?? '') ?? null,
      })),
    };
  }
  /** Records whose name or ID has these words in it, for linking by hand. */
  async records(
    tenant: Workspace,
    form: { goal?: string | undefined; search: string },
  ): Promise<{ records: { id: string; name: string }[] }> {
    const words = form.search.trim().toLowerCase();
    if (!words) return { records: [] };
    const { tables, map } = await this.#mapNow(tenant, form.goal);
    // Whoever types a whole name or ID wants that one
    const rank = ({ id, name }: { id: string; name: string }) => {
      const both = [id.toLowerCase(), name.toLowerCase()];
      if (both.includes(words)) return 0;
      if (words.length < 2 || !both.some((t) => t.includes(words))) return null;
      return both[1]?.startsWith(words) ? 1 : 2;
    };
    let best: { id: string; name: string; rank: number }[] = [];
    const cut = () => {
      best = best.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, 'en-GB')).slice(0, 20);
    };
    for await (const record of this.#each(tenant, map, tables)) {
      const found = rank(record);
      if (found === null || best.some((r) => r.id === record.id)) continue;
      best.push({ ...record, rank: found });
      if (best.length > 200) cut();
    }
    cut();
    return { records: best.map(({ id, name }) => ({ id, name })) };
  }
  /** A person decides about one exact spelling (FR-116). `record` is null when it is none of them. */
  async decide(tenant: Workspace, form: Naming & { name: string; record: string | null }): Promise<void> {
    const { tables, map } = await this.#mapNow(tenant, form.goal);
    const join = joinOf(map, form.table);
    sameNames(map, join, form.about);
    const guess = await this.#in(tenant, (tx) => guessOf(tx, map, join, form.name));
    if (!guess) throw nothing();
    const known =
      form.record === null ||
      guess.records.some((r) => r.id === form.record) ||
      (await this.#records(tenant, map, tables, [form.record])).size > 0;
    if (!known) throw nothing();
    await this.#naming(tenant, form, tables, (tx, id, map, join) =>
      decide(tx, tenant, id, map, join, form.name, form.record),
    );
  }
  async undo(tenant: Workspace, form: Naming & { name: string }): Promise<void> {
    const tables = await tablesNow(this.#o, tenant);
    await this.#naming(tenant, form, tables, (tx, id, map, join) => undo(tx, id, map, join, form.name));
  }
  /** Every name that is the same as one record's, after somebody has read the warning. */
  async approveSame(tenant: Workspace, form: Naming): Promise<{ approved: number }> {
    const tables = await tablesNow(this.#o, tenant);
    let approved = 0;
    await this.#naming(tenant, form, tables, async (tx, id, map, join) => {
      approved = await approveSame(tx, tenant, id, map, join);
    });
    return { approved };
  }

  /** Decisions belong to the draft until it is saved, so there is one from the first of them on. */
  async #naming(
    tenant: Workspace,
    form: Naming,
    tables: Copied[],
    work: (tx: Tx, id: string, map: DataMap, join: Join) => Promise<void>,
  ): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const question = await goal(tx, form.goal);
      const { id } = question;
      await holdDraft(tx, id, 'map');
      const { map } = await stateOf(tx, id, tables);
      const join = joinOf(map, form.table);
      sameNames(map as DataMap, join, form.about);
      // What is suggested may be about rows of before, when only one record had a name
      if ((await countsOf(tx, map as DataMap, tables)).missing.some((w) => w.join?.table === join.table))
        throw new Fault('not-allowed', 'The names are being compared again. Try again in a moment.');
      await work(tx, id, map as DataMap, join);
      await keepDraft(tx, tenant, id, 'map', { map: map as DataMap, names: null });
      await dropSame(tx, question, tables);
    });
  }
  async #edit(
    tenant: Workspace,
    form: { goal: string } & Seen,
    tables: Copied[],
    work: (before: DataMap | null, question: Question) => { map: DataMap; find: boolean },
  ): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const question = await goal(tx, form.goal);
      const { id } = question;
      await hold(tx, id, form);
      const { map: before } = await stateOf(tx, id, tables);
      const { map, find } = work(before, question.question);
      await keepDraft(tx, tenant, id, 'map', { map, names: null });
      const free = tables.some((t) => t.id !== map.main && !map.joins.some((j) => j.table === t.id));
      const missing = (await countsOf(tx, map, tables)).missing.length > 0;
      if (find && free) await queueMatch(tx, tenant, id, 'all');
      else if (missing) await queueMatch(tx, tenant, id);
      if (!find || !free) await dropSame(tx, question, tables);
    });
  }

  async #mapNow(tenant: Workspace, goalId?: string): Promise<{ tables: Copied[]; map: DataMap }> {
    const tables = await tablesNow(this.#o, tenant);
    const { map } = await this.#in(tenant, async (tx) => stateOf(tx, (await goal(tx, goalId)).id, tables));
    if (!map) throw nothing();
    return { tables, map };
  }
  /** The names of some records, for those that are there. */
  async #records(
    tenant: Workspace,
    map: DataMap,
    tables: Copied[],
    ids: (string | null)[],
  ): Promise<Map<string, string>> {
    const wanted = new Set(ids);
    const found = new Map<string, string>();
    if (wanted.size === 0) return found;
    for await (const { id, name } of this.#each(tenant, map, tables)) {
      if (!wanted.has(id) || found.has(id)) continue;
      found.set(id, name);
      if (found.size === wanted.size) break;
    }
    return found;
  }
  /** Every row of the main table, one at a time, because there may be millions. */
  async *#each(tenant: Workspace, map: DataMap, tables: Copied[]): AsyncGenerator<{ id: string; name: string }> {
    const main = tables.find((t) => t.id === map.main);
    if (!main) return;
    for await (const row of this.#copies.each(tenant, main.place, map.name ? [map.id, map.name] : [map.id])) {
      const id = String(row[map.id] ?? '');
      if (id) yield { id, name: String((map.name && row[map.name]) ?? '') };
    }
  }
  #in<T>(tenant: Workspace, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#o.db.withTenant(tenant, work);
  }
}

const nothing = () => new Fault('not-found', 'This is no longer here. Load the page again.');
const labelOf = (tables: Copied[], id: string) => tables.find((t) => t.id === id)?.label ?? '';
/** "“A”, “B” and 2 more, which are no longer here." */
const noLonger = (gone: string[]) =>
  `${gone.slice(0, 3).join(', ')}${gone.length > 3 ? ` and ${gone.length - 3} more` : ''}, which ${gone.length === 1 ? 'is' : 'are'} no longer here.`;

/** Whoever changes the draft takes turns. */
async function hold(tx: Tx, id: string, form: Seen): Promise<void> {
  await holdDraft(tx, id, 'map');
  await seenDraft(tx, id, 'map', form);
}
/** `about` says which IDs and which column of names the person was looking at. */
interface Naming {
  goal: string;
  table: string;
  about: string;
}
export interface NamesPage {
  about: string;
  counts: NameCounts;
  same: number;
  total: number;
  names: (NameRow & { record: string | null })[];
}
/** The same number can be another client's in another column, so a decision made for one is never taken for the other. */
function sameNames(map: DataMap, join: Join, about: string): void {
  if (aboutOf(map, join).toString('hex') !== about)
    throw new Fault('not-allowed', 'Somebody changed how these names are matched. Look at them again, then decide.');
}
function joinOf(map: DataMap | null, table: string): Join {
  const join = map?.joins.find((j) => j.table === table && j.by === 'name');
  if (!join) throw nothing();
  return join;
}
function happened(map: DataMap, main: Copied, counts: Counts | null): number | null {
  if (map.outcome.kind === 'yes_no') return counts?.main?.happened ?? null;
  const column = main.columns.find((c) => c.name === map.outcome.column);
  return column?.type === 'date' ? main.rows - column.blank : null;
}

/** What has to be put right before a map can be saved. */
function problemsOf(map: DataMap, tables: Copied[], counts: Counts, { noun }: Question): Record<string, string> {
  const problems: Record<string, string> = {};
  const main = tables.find((t) => t.id === map.main);
  const type = (name: string) => main?.columns.find((c) => c.name === name)?.type;
  const { rows = 0, records = 0 } = counts.main ?? {};
  if (counts.main && rows === 0) problems.main = 'This table has no rows.';
  else if (counts.main && records < rows * 0.9)
    problems.id = `Only ${percent(records / rows)} of its values are different, so it cannot say which ${noun} is meant.`;
  const { kind } = map.outcome;
  const [holds, other] = kind === 'date' ? ['dates', 'Yes or no'] : ['yes or no answers', 'A date'];
  if (type(map.outcome.column) !== kind)
    problems.outcome = main?.columns.some((c) => c.type === kind)
      ? `This column does not hold ${holds}.`
      : `No column in “${main?.label}” holds ${holds}. Choose “${other}” instead.`;
  if (map.outcome.kind === 'date' && !map.start)
    problems.start = `A start date is needed, so that no ${noun} is counted before its start.`;
  for (const j of map.joins) {
    const count = counts.joins.get(j.table);
    if (j.on && count && 'id' in count && count.id.found < count.id.rows * 0.05)
      problems[j.table] =
        `Fewer than 5% of rows in “${labelOf(tables, j.table)}” find their ${noun}. Choose another column or switch the join off.`;
    if (j.on && count && 'name' in count && count.name.names > MOST_NAMES)
      problems[j.table] =
        `“${j.column}” holds ${count.name.names.toLocaleString('en-GB')} different names, and nobody can look through more than ${MOST_NAMES.toLocaleString('en-GB')}. Choose another column or switch the join off.`;
  }
  return problems;
}
const percent = (share: number) => `${Math.floor(share * 100)}%`;

const examples = (values: unknown[]) =>
  [
    ...new Set(
      values.flatMap((v) =>
        v === null || v === undefined ? [] : [String(v === true ? 'Yes' : v === false ? 'No' : v).slice(0, 40)],
      ),
    ),
  ].slice(0, 3);
