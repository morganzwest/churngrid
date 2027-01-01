import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { COLUMNS, type Invoice } from '@churngrid/books';
import {
  type ColumnPlan,
  type ConnectProblem,
  ConnectResult,
  type FileChoices,
  type FilePass,
  type FileProfile,
  isBooks,
  isFetched,
  type JobClaims,
  LookResult,
  MOST_PARTS,
  newId,
  type Refusal,
  type Sight,
  TableCompareResult,
  TableCopyResult,
  type TablePlan,
} from '@churngrid/contract';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  schema,
  sql,
  type Tx,
} from '@churngrid/db';
import { Busy, type Inside } from '@churngrid/egress';
import { append } from '@churngrid/ledger';
import { over, tell } from '@churngrid/notifications';
import { CannotDo, type Handler, type Json, NotYet, TryAgain, type Work } from '@churngrid/queue';
import type { Item } from '@churngrid/storage';
import type { TokenMaker } from '@churngrid/tokens';
import { emit } from '@churngrid/webhooks';
import { nextDue } from './begin.ts';
import { blockedIn } from './blocked.ts';
import { many } from './catalogue.ts';
import { changeOf, noted, retyped, type TableChange } from './changes.ts';
import { type Connection, countTry, leftAlone, passFor, removeConnection } from './connections.ts';
import { gather, INVOICES } from './fetched.ts';
import { dropLater, newInTables } from './later.ts';
import { type Manifest, readManifest } from './manifest.ts';
import type { Parts, Workspace } from './parts.ts';
import { hiddenIn, problemOf } from './problems.ts';
import { CannotConnect } from './roles.ts';
import { removeUpload } from './uploads.ts';

const {
  batches,
  connections,
  jobs,
  matchCounts,
  nameLinks,
  sources,
  sourceTables,
  schemaVersions,
  snapshots,
  uploads,
} = schema;
const HOUR = 3600;
/** Longer than any job may take, because the parts are written at its end. */
const PASS = 2 * HOUR;

/** Asks one of the private services for one thing. A place that is taken is waited for. */
export async function askService(
  service: Inside,
  tokens: TokenMaker,
  { id, tenant, signal }: Work,
  what: Pick<JobClaims, 'for' | 'kind'>,
  input: object,
  progress: (percent: number, doing?: string) => void,
): Promise<unknown> {
  const token = tokens.job({ ...what, job: id, org: tenant.orgId, workspace: tenant.workspaceId }, HOUR);
  const event = await service.job(token, input, { signal, progress }).catch((error) => {
    throw error instanceof Busy ? new NotYet() : error;
  });
  if (event.type === 'done') return event.result;
  // Something went wrong over there. This counts as a try, so that it does not go on for ever
  if (event.again) throw new Error(`The ${what.for} failed`);
  throw new CannotDo(event.problem ?? 'The work could not be done.');
}
export const ask = (o: Parts, work: Work, input: object, progress: (percent: number) => void) =>
  askService(o.reader, o.tokens, work, { for: 'reader', kind: 'read' }, input, progress);
/**
 * The same, about something that was fetched a moment ago. It waits here for a place, because a job that begins again
 * would fetch it all again, and could use up every call that a service allows in a day.
 */
const askOfFetched: typeof ask = async (o, work, input, progress) => {
  for (const until = Date.now() + WAITING; ; )
    try {
      return await ask(o, work, input, progress);
    } catch (error) {
      if (!(error instanceof NotYet) || Date.now() > until) throw error;
      await pause(2000, undefined, { signal: work.signal });
    }
};
/** Invoices come a page at a time, and that is the first half. */
const half = (progress: (percent: number) => void) => (percent: number) => progress(50 + percent / 2);
/** Less than the hour for which the reader may open their file. */
const WAITING = 45 * 60 * 1000;
const text = (value: Json | undefined) => String(value ?? '');

/** A first look at an upload, for the preview. */
const look = (o: Parts): Handler => ({
  async run(work) {
    const { tenant, refs } = work;
    const [id, number] = [text(refs.upload), Number(refs.look)];
    const [upload] = await o.db.withTenant(tenant, (tx) => tx.select().from(uploads).where(eq(uploads.id, id)));
    if (upload?.look !== number || upload.status !== 'looking') throw new CannotDo('This file is no longer here.');
    const file = await o.store.pass(tenant, { kind: 'upload', upload: id }, PASS);
    const { found, refused } = LookResult.parse(
      await ask(o, work, { do: 'look', file, choices: upload.choices }, work.progress),
    );
    if (found) await write(o, tenant, { kind: 'look', of: id, number }, found);
    return {
      save: async (tx) => {
        const still = await tx
          .update(uploads)
          .set(found ? { status: 'ready' } : { status: 'refused', problem: refused ?? UNREADABLE })
          .where(and(eq(uploads.id, id), eq(uploads.look, number)))
          .returning({ id: uploads.id });
        // Somebody closed it in the meantime, and nothing of it may stay behind
        if (!still[0]) return o.store.removeLooks(tenant, id);
        if (refused)
          await append(tx, tenant, { type: 'source.refused', text: `File refused: ${refused.title}`, ref: id });
      },
    };
  },
  async stopped(tx, _, _how, problem, refs) {
    await tx
      .update(uploads)
      .set({ status: 'refused', problem: { ...UNREADABLE, ...(problem ? { text: problem.slice(0, 400) } : {}) } })
      .where(and(eq(uploads.id, text(refs.upload)), eq(uploads.look, Number(refs.look))));
  },
});
const UNREADABLE: Refusal = {
  title: 'This file could not be read',
  text: 'It may be damaged. Export it again and try once more.',
};
/** Somebody who only changed how a file is read goes back to what they had. Its first look is still there. */
const notSeen = ({ before }: Work['refs'], problem: Connection['problem']) =>
  before
    ? { status: 'ready' as const, choices: before as FileChoices, problem }
    : { status: 'refused' as const, problem };
/** Signs in to somebody's own database, or fetches what they gave, and says which tables there are. */
const connect = (o: Parts): Handler => ({
  async run(work) {
    const { tenant, refs } = work;
    const id = text(refs.connection);
    const [row] = await o.db.withTenant(tenant, (tx) => tx.select().from(connections).where(eq(connections.id, id)));
    if (row?.status !== 'testing') throw new CannotDo('This connection is no longer here.');
    const looked = isBooks(row.kind)
      ? newest(o, work, row)
      : isFetched(row.kind)
        ? firstLook(o, work, row)
        : signIn(o, work, row);
    const { found, failed, refused }: ConnectResult & LookResult = await looked.catch(noConnection);
    const problem = refused ? { ...problemOf('broken-off', row), refusal: refused } : failed && problemOf(failed, row);
    if (found) await write(o, tenant, { kind: 'look', of: id, number: 1 }, found);
    return {
      save: async (tx) => {
        await countTry(tx, tenant, row, failed);
        const still = await tx
          .update(connections)
          .set(found ? { status: 'ready' } : notSeen(refs, problem ?? null))
          .where(eq(connections.id, id))
          .returning({ id: connections.id });
        if (!still[0]) return o.store.removeLooks(tenant, id);
        if (problem)
          await append(tx, tenant, {
            type: 'source.refused',
            text: `Connection refused: ${problem.refusal.title}`,
            ref: id,
          });
      },
    };
  },
  async stopped(tx, _, _how, problem, refs) {
    const id = text(refs.connection);
    const [row] = await tx.select().from(connections).where(eq(connections.id, id));
    if (!row) return;
    const { field, refusal } = problemOf('broken-off', row);
    await tx
      .update(connections)
      .set(notSeen(refs, { field, refusal: problem ? { ...refusal, text: problem } : refusal }))
      .where(eq(connections.id, id));
  },
});
async function signIn(o: Parts, work: Work, row: Connection): Promise<ConnectResult> {
  const database = await passFor(o, work.tenant, row, work.id, true);
  return ConnectResult.parse(await ask(o, work, { do: 'connect', database }, work.progress));
}
/** The newest invoices, to show what there is. */
async function newest(o: Parts, work: Work, row: Connection): Promise<ConnectResult> {
  const { file, of } = await gather(o, work, row, true);
  const looked = await askOfFetched(o, work, { do: 'look', file, choices: {} }, half(work.progress));
  const { found } = LookResult.parse(looked);
  await arrived(o, work, row);
  const [table] = found?.tables ?? [];
  if (!found || !table) throw new Error('Our own file could not be read');
  const about = of > table.rows ? { rows: of, about: true } : {};
  const columns = table.columns.map((c) => ({
    ...c,
    ...{ type: COLUMNS[c.name as keyof Invoice], writing: {}, flag: null },
    ...{ assumed: false, misfits: 0, misfit_examples: [] },
  }));
  return { found: { ...found, tables: [{ ...table, name: INVOICES, columns, ...about }] } };
}
/** A sheet or a file behind a link is shown like one that somebody uploads. */
async function firstLook(o: Parts, work: Work, row: Connection): Promise<LookResult> {
  try {
    const { file } = await gather(o, work, row);
    return LookResult.parse(await askOfFetched(o, work, { do: 'look', file, choices: row.choices }, work.progress));
  } finally {
    await arrived(o, work, row);
  }
}
/** The reader has it, and nothing of it stays outside the copy. */
const arrived = (o: Parts, work: Work, row: Connection) =>
  o.store.remove(work.tenant, { kind: 'fetched', connection: row.id });
/** When it had failed before anybody asked the reader. */
const noConnection = (error: unknown): { failed: ConnectProblem } => {
  if (error instanceof CannotConnect) return { failed: error.failed };
  throw error;
};

/** Writes a file that a try before this one may have left behind. */
async function write(o: Parts, tenant: Workspace, item: Parameters<Parts['store']['write']>[1], what: object) {
  await o.store.remove(tenant, item);
  await o.store.write(tenant, item, Buffer.from(JSON.stringify(what satisfies FileProfile | Manifest | object)));
}

/** What a copy of one table came to. It is kept with the job, so it is small. */
type Done = {
  rows: number;
  fingerprint: string;
  /** The copy that holds its list of parts. */
  at: string;
  /** For a database, how far it came. */
  mark: { column: string; until: string } | null;
  /** Whether every row was asked for, and how many that were. */
  whole: boolean;
  asked: number;
  allowed: number;
  /** Columns nobody has decided about. Nothing when no row was read, which says nothing about columns. */
  added: schema.Noted[] | null;
  /** Why these may not be all the rows there are. */
  sight: Sight | null;
};
type Outcome =
  | { done: Done }
  | { refused: Refusal }
  /** Names only. The rest is in a file, because it quotes rows. */
  | { missing: string[]; retyped: string[] }
  | { failed: ConnectProblem };
/** Outside trouble that may be over in a while. Nobody sits and waits for a scheduled copy, so it can (FR-45). */
const PASSING: ConnectProblem[] = [
  ...(['name-not-found', 'no-answer', 'too-many-connections', 'busy', 'broken-off'] as const),
  // HubSpot may end an access token when it gives another one, even while a copy is using it
  'not-connected',
];
type Table = typeof sourceTables.$inferSelect;
/** How the rows of one table are asked for. */
interface Ask {
  copy(table: Table, plan: TablePlan, before: Manifest | undefined): Promise<object>;
  compare(table: Table, how: object): Promise<object>;
  ask: typeof ask;
}

const fromFile = (o: Parts, tenant: Workspace, upload: typeof uploads.$inferSelect, refs: Work['refs']): Ask => {
  const which = async (table: Table) => ({
    file: await o.store.pass(tenant, { kind: 'upload', upload: upload.id }, PASS),
    choices: upload.choices,
    table: 'as' in refs ? refs.as : table.name,
  });
  return {
    copy: async (table, plan) => ({ do: 'copy', ...(await which(table)), plan }),
    compare: async (table, how) => ({ do: 'compare', ...(await which(table)), ...how }),
    ask,
  };
};

/** After this long every row is read again. A row whose change left no trace is then right once more. */
const WHOLE_EVERY = 7 * 24 * HOUR * 1000;
const allowedIn = ({ blocked }: TablePlan) => blocked?.columns.reduce((n, c) => n + c.allowed.length, 0) ?? 0;
const fromDatabase = (o: Parts, work: Work, row: Connection, sameShape: boolean, last: string | undefined): Ask => ({
  async copy(table, plan, before) {
    const { tenant } = work;
    const { synced } = table;
    const useful =
      synced &&
      before &&
      sameShape &&
      // Which rows it may see can change, and none of them would say so. Most sign-ins to SQL Server cannot tell whether
      // any are hidden, and reading everything each time for all of those would cost their servers too much
      table.sight !== 'part' &&
      table.sight !== 'filtered' &&
      synced.copy === last &&
      before.key === table.key &&
      before.misfits.length === 0 &&
      before.shortened === 0 &&
      (synced.allowed ?? 0) === allowedIn(plan) &&
      Date.now() - Date.parse(synced.wholeAt) < WHOLE_EVERY;
    const parts: FilePass[] = [];
    if (useful)
      for (let from = 0; from < before.parts.length; from += 16)
        parts.push(...(await passes(o, tenant, before, from, from + 16)));
    return {
      do: 'copy-table',
      // Last, because its way out is open for two minutes only
      database: await passFor(o, tenant, row, work.id),
      table: table.name,
      partly: table.partly,
      plan,
      since: useful ? { mark: synced.mark, parts, blocked: before.blocked, alike: before.alike } : null,
    };
  },
  compare: async (table, how) => ({
    do: 'compare-table',
    database: await passFor(o, work.tenant, row, work.id),
    table: table.name,
    partly: table.partly,
    ...how,
  }),
  ask,
});
/** Out of one file for every table, so that all of them are of the same moment. */
const fromFetched = (o: Parts, work: Work, row: Connection): Ask => {
  let fetched: ReturnType<typeof gather> | undefined;
  const books = isBooks(row.kind);
  const which = async (table: Table) => {
    fetched ??= gather(o, work, row);
    await fetched;
    // A new pass for each, because the ones before may have waited long for a place
    const file = await o.store.pass(work.tenant, { kind: 'fetched', connection: row.id }, PASS);
    // The invoices are ours, and are one table without a name
    return { file, choices: row.choices, table: books ? null : table.name };
  };
  return {
    copy: async (table, plan) => ({ do: 'copy', ...(await which(table)), plan }),
    compare: async (table, how) => ({ do: 'compare', ...(await which(table)), ...how }),
    ask: (o, work, input, progress) => askOfFetched(o, work, input, books ? half(progress) : progress),
  };
};
/** For the reader, to look into parts of an earlier copy. */
const passes = (o: Parts, tenant: Workspace, { table, parts }: Manifest, from: number, to: number) =>
  Promise.all(
    parts
      .slice(from, to)
      .map(({ snapshot }, i) => o.store.pass(tenant, { kind: 'snapshot', snapshot, table, part: from + i }, PASS)),
  );

type Copied = (tx: Tx, tenant: Workspace, tables: string[]) => Promise<void>;
/** Copies every table of a source, out of an upload or a database (FR-44). */
const copy = (o: Parts, copied: Copied): Handler => ({
  async run(work) {
    const { tenant, refs } = work;
    const id = text(refs.source);
    const from = await load(o, tenant, id, refs);
    const { upload, connection, last } = from;
    const { snapshot } = await work.stage('start', async () => {
      await clearUnfinished(o, tenant, id, work.id);
      // What was found the last time something had changed
      await o.store.removeLooks(tenant, id);
      return { snapshot: newId('snapshot') };
    });
    const tables: Record<string, Done> = {};
    const changes: { id: string; number: number; label: string; missing: string[]; retyped: string[] }[] = [];
    const accept = (refs.accept ?? {}) as Record<string, string[]>;
    const fetched =
      connection && (isBooks(connection.kind) || isFetched(connection.kind))
        ? fromFetched(o, work, connection)
        : undefined;
    try {
      for (const [i, table] of from.tables.entries()) {
        const before = last?.tables[table.id]?.at;
        const how = upload
          ? fromFile(o, tenant, upload, refs)
          : (fetched ?? fromDatabase(o, work, connection, last?.shape === from.shape.number, before));
        const make = async (): Promise<Outcome> => {
          const made = await copyTable(o, work, {
            snapshot,
            table,
            how,
            columns: from.shape.tables[table.id] ?? [],
            before,
            accepted: accept[table.id] ?? [],
            change: { kind: 'look', of: id, number: i + 1 },
            progress: (percent) => work.progress((100 * i + percent) / from.tables.length),
          }).catch(noConnection);
          if (refs.auto && 'failed' in made && PASSING.includes(made.failed)) {
            // For whoever looks at the source meanwhile, and for the end if it never works
            const { refusal: problem } = problemOf(made.failed, connection);
            await o.db.withTenant(tenant, (tx) => tx.update(sources).set({ problem }).where(eq(sources.id, id)));
            throw new TryAgain(problem.title);
          }
          return made;
        };
        // What is fetched again may have changed, so no tab of the one before is kept
        const outcome = connection && isFetched(connection.kind) ? await make() : await work.stage(table.id, make);
        if ('done' in outcome) {
          tables[table.id] = outcome.done;
          continue;
        }
        // The others are looked at too, so that everything can be settled in one go
        if ('missing' in outcome) {
          changes.push({ id: table.id, number: i + 1, label: table.label, ...outcome });
          continue;
        }
        // One table that cannot be copied means no copy at all. The last good one stays in use (FR-45)
        await o.store.removeCopy(tenant, snapshot);
        const failed = 'failed' in outcome ? outcome.failed : undefined;
        const problem =
          'refused' in outcome
            ? outcome.refused
            : failed === 'hidden-rows'
              ? hiddenIn(table)
              : problemOf(outcome.failed, connection).refusal;
        return {
          save: async (tx) => {
            if (connection) await countTry(tx, tenant, connection, failed);
            await tx
              .update(sources)
              // Asking again every night with a password that is wrong could lock the account
              .set({ status: 'failed', problem, ...(failed === 'sign-in-refused' ? { dueAt: null } : {}) })
              .where(eq(sources.id, id));
            await tell(tx, tenant, { kind: 'source.failed', ref: id });
            await over(tx, id, 'source.changed');
            await append(tx, tenant, { type: 'source.failed', text: `Copying failed: ${problem.title}`, ref: id });
          },
        };
      }
    } finally {
      if (fetched) await arrived(o, work, connection as Connection);
    }
    if (changes.length > 0) {
      await o.store.removeCopy(tenant, snapshot);
      return {
        save: async (tx) => {
          if (connection) await countTry(tx, tenant, connection);
          const changed = {
            job: work.id,
            tables: changes.map(({ id, number }) => ({ id, number })),
            ...(upload ? { upload: upload.id } : {}),
            ...('as' in refs ? { as: refs.as as string | null } : {}),
          };
          // Nothing is planned until somebody has said what happened (FR-46)
          await tx
            .update(sources)
            .set({ status: 'changed', problem: inShort(changes), changed, dueAt: null })
            .where(eq(sources.id, id));
          await emit(tx, tenant, {
            type: 'source.drift',
            goal: null,
            data: { source_id: id, source: from.source.name },
          });
          await tell(tx, tenant, { kind: 'source.changed', ref: id });
          // Whatever was wrong with it before, this is what somebody has to do now
          await over(tx, id, 'source.failed');
          // It is needed again once that is done
          if (upload)
            await tx
              .update(uploads)
              .set({ expiresAt: sql`now() + interval '7 days'` })
              .where(eq(uploads.id, upload.id));
          await append(tx, tenant, {
            type: 'source.failed',
            text: 'Copying stopped, because the columns have changed',
            ref: id,
          });
        },
      };
    }
    const added = await newInTables(
      o,
      tenant,
      Object.entries(tables).map(([id, { at }]) => ({ id, now: at, before: last?.tables[id]?.at })),
      work.signal,
    );
    const same =
      last?.shape === from.shape.number && Object.entries(tables).every(([t, d]) => last.tables[t]?.at === d.at);
    const rows = Object.values(tables).reduce((n, t) => n + t.rows, 0);
    return {
      result: { same, rows, asked: Object.values(tables).reduce((n, t) => n + t.asked, 0) },
      save: async (tx) => {
        const number = (last?.number ?? 0) + (same ? 0 : 1);
        if (!same)
          await tx.insert(snapshots).values({
            id: snapshot,
            orgId: tenant.orgId,
            workspaceId: tenant.workspaceId,
            sourceId: id,
            number,
            shape: from.shape.number,
            rows,
            fingerprint: ofCopy(tables),
            tables,
          });
        await tx
          .update(sources)
          .set({
            status: 'ok',
            problem: null,
            syncedAt: sql`now()`,
            ...(upload ? { detail: upload.name } : {}),
            // It had stopped until somebody put something right, and now it goes on
            ...(from.source.every !== 'hand' && !from.source.dueAt ? { dueAt: nextDue(from.source.every) } : {}),
          })
          .where(eq(sources.id, id));
        for (const table of from.tables) {
          const { added, sight = null } = tables[table.id] ?? {};
          await tx
            .update(sourceTables)
            .set({ sight, ...(added ? { added } : {}) })
            .where(eq(sourceTables.id, table.id));
        }
        await over(tx, id);
        // It has done its work, so it does not stay for the rest of the day
        if (upload) await tx.update(uploads).set({ expiresAt: sql`now()` }).where(eq(uploads.id, upload.id));
        if (connection) {
          await countTry(tx, tenant, connection);
          for (const table of from.tables) await remember(tx, table, tables[table.id]);
        }
        await append(tx, tenant, {
          type: 'source.synced',
          text: same ? 'Synced. Nothing had changed' : `Copy v${number} made, ${many(rows, 'row')}`,
          ref: id,
          detail: { copy: number, rows },
        });
        const [own] = await tx.select({ at: jobs.createdAt }).from(jobs).where(eq(jobs.id, work.id));
        const without = own ? await dropLater(tx, id, own.at, added) : [];
        const other = Object.entries(tables).filter(([t, d]) => last?.tables[t]?.fingerprint !== d.fingerprint);
        await copied(tx, tenant, [...new Set([...other.map(([t]) => t), ...without])]);
      },
    };
  },
  async stopped(tx, tenant, how, problem, refs) {
    const id = text(refs.source);
    const words = { title: 'The last copy was not finished', text: (problem ?? 'It was stopped.').slice(0, 400) };
    const [before] = await tx.select({ problem: sources.problem }).from(sources).where(eq(sources.id, id));
    // It tried again and again, and what went wrong each time is written down already
    const known = how === 'failed' && !problem ? before?.problem : undefined;
    const stopped = await tx
      .update(sources)
      .set({ status: 'failed', problem: known ?? words })
      .where(and(eq(sources.id, id), isNull(sources.removedAt)))
      .returning({ id: sources.id });
    if (stopped[0] && how === 'failed') {
      await tell(tx, tenant, { kind: 'source.failed', ref: id });
      await over(tx, id, 'source.changed');
    }
    if (stopped[0])
      await append(tx, tenant, {
        type: 'source.failed',
        text:
          how === 'cancelled'
            ? 'Copying was stopped'
            : known
              ? `Copying failed after four tries: ${known.title}`
              : 'Copying failed',
        ref: id,
      });
  },
});

/** For the list of sources. The page itself says all of it. */
function inShort(changes: { label: string; missing: string[]; retyped: string[] }[]): Refusal {
  const first = changes.find((c) => c.missing.length > 0);
  if (first) return gone(first.label, first.missing);
  const [{ label, retyped: names } = { label: '', retyped: [] }] = changes;
  const [name = ''] = names;
  return {
    title: `${names.length === 1 ? 'A column holds' : `${names.length} columns hold`} something else in “${label.slice(0, 60)}”`,
    text: `Many values of “${name.slice(0, 40)}”${names.length > 1 ? ' and others' : ''} no longer fit. The last good copy is still in use.`,
  };
}
const gone = (table: string, missing: string[]): Refusal => ({
  title: `${missing.length === 1 ? 'A column has' : `${missing.length} columns have`} gone from “${table.slice(0, 60)}”`,
  text: `${missing
    .slice(0, 5)
    .map((m) => `“${m.slice(0, 40)}”`)
    .join(
      ', ',
    )}${missing.length > 5 ? ' and others' : ''} ${missing.length === 1 ? 'was' : 'were'} there before. The last good copy is still in use.`,
});
const hash = (what: unknown) => createHash('sha256').update(JSON.stringify(what)).digest();
/** Of one table: the columns it has, and the rows. */
export const ofTable = (columns: ColumnPlan[], parts: { fingerprint: string }[]) =>
  hash([columns.filter((c) => c.keep).map((c) => [c.name, c.type]), parts.map((p) => p.fingerprint)]).toString('hex');
/** Of a whole copy. */
export const ofCopy = (tables: Record<string, { fingerprint: string }>) =>
  hash(Object.entries(tables).map(([t, d]) => [t, d.fingerprint]));

/** Where the next copy of a table can go on from. */
async function remember(tx: Tx, table: Table, done: Done | undefined): Promise<void> {
  const wholeAt = done?.whole ? new Date().toISOString() : table.synced?.wholeAt;
  const synced = done?.mark && wholeAt ? { copy: done.at, mark: done.mark, wholeAt, allowed: done.allowed } : null;
  await tx.update(sourceTables).set({ synced }).where(eq(sourceTables.id, table.id));
}

async function load(o: Parts, tenant: Workspace, id: string, refs: Work['refs']) {
  return o.db.withTenant(tenant, async (tx) => {
    const [source] = await tx
      .select()
      .from(sources)
      .where(and(eq(sources.id, id), isNull(sources.removedAt)));
    if (!source) throw new CannotDo('This source was removed.');
    const from = await origin(tx, source, text(refs.upload));
    const tables = await tx
      .select()
      .from(sourceTables)
      .where(eq(sourceTables.sourceId, id))
      .orderBy(asc(sourceTables.position));
    const [shape] = await tx
      .select()
      .from(schemaVersions)
      .where(eq(schemaVersions.sourceId, id))
      .orderBy(desc(schemaVersions.number))
      .limit(1);
    if (!shape) throw new Error('A source without a shape');
    const [last] = await tx
      .select()
      .from(snapshots)
      .where(eq(snapshots.sourceId, id))
      .orderBy(desc(snapshots.number))
      .limit(1);
    return { ...from, source, tables, shape, last };
  });
}

async function origin(tx: Tx, source: typeof sources.$inferSelect, uploadId: string) {
  if (source.kind === 'file') {
    const [upload] = await tx.select().from(uploads).where(eq(uploads.id, uploadId));
    if (!upload) throw new CannotDo('The file is no longer here. Press “Replace the file” and choose it again.');
    return { upload, connection: undefined };
  }
  const [connection] = await tx
    .select()
    .from(connections)
    .where(eq(connections.id, source.connectionId ?? ''));
  if (!connection) throw new CannotDo('There is no sign-in for this source any more. Enter it again.');
  const alone = await leftAlone(tx, connection);
  if (alone) throw new CannotDo(alone);
  return { upload: undefined, connection };
}

async function copyTable(
  o: Parts,
  work: Work,
  a: {
    snapshot: string;
    table: Table;
    how: Ask;
    columns: ColumnPlan[];
    before: string | undefined;
    /** Columns somebody has said may hold values that do not fit. */
    accepted: string[];
    /** Where to put what was found when the table has changed. */
    change: Extract<Item, { kind: 'look' }>;
    progress: (percent: number) => void;
  },
): Promise<Outcome> {
  const { tenant } = work;
  const { snapshot, table, columns } = a;
  const before = a.before === undefined ? undefined : await readManifest(o.store, tenant, table.id, a.before);
  // Whatever an earlier try had written. Nothing refers to it, and no part is ever written over another
  await o.store.removeCopy(tenant, snapshot, table.id);
  const items = Array.from(
    { length: MOST_PARTS },
    (_, part) => ({ kind: 'snapshot', snapshot, table: table.id, part }) as const,
  );
  // Parts can only be shared if they were split up the same way
  const last = before?.key === table.key ? before.parts : [];
  const blocked = await o.db.withTenant(tenant, (tx) => blockedIn(tx, o.vault, tenant, table));
  const plan: TablePlan = {
    columns,
    key: table.key,
    last: last.map((p) => p.fingerprint),
    parts: await o.store.passesToWrite(tenant, items, PASS),
    ...(blocked ? { blocked } : {}),
  };
  const {
    copied,
    shape,
    refused,
    failed,
    mark = null,
    whole = true,
    asked = copied?.rows ?? 0,
    sight = null,
  } = TableCopyResult.parse(await a.how.ask(o, work, await a.how.copy(table, plan, before), a.progress));
  if (failed) return { failed };
  if (refused) return { refused };
  if (!copied || retyped(copied, before, a.accepted).length > 0) {
    await o.store.removeCopy(tenant, snapshot, table.id);
    const found = await whatChanged(o, work, a, before);
    if ('failed' in found || 'refused' in found) return found;
    // It was put back while this was looking. Another try will do
    if (found.missing.length + found.retyped.length === 0) throw new Error('The change has gone again');
    await write(o, tenant, a.change, found);
    return { missing: found.missing.map((m) => m.name), retyped: found.retyped.map((r) => r.name) };
  }
  const parts = copied.parts.map((p, i) => {
    const from = p.size === null ? last[i]?.snapshot : snapshot;
    if (!from) throw new Error('A part is in no copy');
    return { snapshot: from, fingerprint: p.fingerprint, rows: p.rows };
  });
  const added = shape ? noted(shape.added) : null;
  const allowed = allowedIn(plan);
  const fingerprint = ofTable(columns, parts);
  // The same rows, unless the file of now says more about them, or a value that did not fit has been put right
  const same =
    isDeepStrictEqual(before?.misfits, copied.misfits) &&
    before?.blocked === (copied.blocked ?? 0) &&
    before.alike === (copied.alike ?? 0) &&
    !before.columns.some((c) => c.last === undefined);
  if (a.before !== undefined && same && copied.parts.every((p) => p.size === null) && parts.length === last.length)
    return { done: { rows: copied.rows, fingerprint, at: a.before, mark, whole, asked, allowed, added, sight } };
  const { rows, no_key, skipped, shortened, misfits } = copied;
  const manifest: Manifest = {
    table: table.id,
    key: table.key,
    rows,
    columns: copied.columns,
    no_key,
    skipped,
    shortened,
    blocked: copied.blocked ?? 0,
    alike: copied.alike ?? 0,
    misfits,
    parts,
  };
  await write(o, tenant, { kind: 'manifest', snapshot, table: table.id }, manifest);
  return { done: { rows, fingerprint, at: snapshot, mark, whole, asked, allowed, added, sight } };
}

/** Lays the rows of now beside some of the last copy, to say what became of each column (FR-47). */
async function whatChanged(
  o: Parts,
  work: Work,
  a: Pick<Parameters<typeof copyTable>[2], 'table' | 'how' | 'columns' | 'accepted' | 'progress'>,
  before: Manifest | undefined,
): Promise<TableChange | { failed: ConnectProblem } | { refused: Refusal }> {
  // Enough rows to be sure, and never the whole of a large table
  let most = 0;
  for (let rows = 0; before && most < Math.min(16, before.parts.length) && rows < 20_000; most++)
    rows += before.parts[most]?.rows ?? 0;
  const last = before ? await passes(o, work.tenant, before, 0, most) : [];
  const how = await a.how.compare(a.table, { plan: a.columns, key: a.table.key, last });
  const { found, failed, refused } = TableCompareResult.parse(await a.how.ask(o, work, how, a.progress));
  if (failed) return { failed };
  if (!found) return { refused: refused ?? UNREADABLE };
  return changeOf(a.columns, found, before, a.accepted);
}

/** Files of copies that were never finished. Nothing refers to them, but they hold rows. */
async function clearUnfinished(
  o: Pick<Parts, 'db' | 'store'>,
  tenant: Workspace,
  source: string,
  except: string,
  most = 20,
): Promise<void> {
  const begun = await o.db.withTenant(tenant, async (tx) => {
    const rows = await tx
      .select({ snapshot: sql<string | null>`${jobs.stages} -> 'start' ->> 'snapshot'` })
      .from(jobs)
      .where(
        and(
          eq(jobs.kind, 'copy'),
          sql`${jobs.refs} ->> 'source' = ${source}`,
          ne(jobs.id, except),
          sql`${jobs.status} in ('failed', 'cancelled')`,
        ),
      )
      .orderBy(desc(jobs.createdAt))
      .limit(most);
    return rows.flatMap((r) => r.snapshot ?? []);
  });
  for (const snapshot of begun) await o.store.removeCopy(tenant, snapshot);
}

/** `copied` is told in the same transaction which tables have other rows now. */
export const handlers = (o: Parts, copied: Copied): Record<string, Handler> => ({
  look: look(o),
  connect: connect(o),
  copy: copy(o, copied),
});

/** Deletes uploads and sign-ins nobody uses after a day, and the copies of a source 30 days after it was removed (FR-48). */
type Tidying = Pick<Parts, 'db' | 'store' | 'vault' | 'approvals'>;
export async function tidy(o: Tidying, signal: AbortSignal): Promise<void> {
  const due = await o.db.withoutTenant((tx) =>
    tx.execute<{ org_id: string; workspace_id: string }>(sql`select * from churngrid.sources_to_tidy(100)`),
  );
  for (const { org_id, workspace_id } of due) {
    if (signal.aborted) return;
    const tenant: Workspace = {
      orgId: org_id,
      workspaceId: workspace_id,
      actor: { kind: 'system', id: 'worker', route: 'Schedule', address: null },
    };
    await tidyOne(o, tenant);
  }
}
async function tidyOne(o: Tidying, tenant: Workspace): Promise<void> {
  const { old, signIns, removed } = await o.db.withTenant(tenant, async (tx) => ({
    old: await tx.select().from(uploads).where(lte(uploads.expiresAt, sql`now()`)).limit(100),
    signIns: await tx.select().from(connections).where(lte(connections.expiresAt, sql`now()`)).limit(100),
    removed: await tx
      .select({ id: sources.id })
      .from(sources)
      .where(and(lte(sources.removedAt, sql`now() - interval '30 days'`), isNull(sources.clearedAt))),
  }));
  for (const upload of old) await removeUpload(o, tenant, upload);
  for (const row of signIns) {
    if (row.status !== 'used') {
      await removeConnection(o, tenant, row);
      continue;
    }
    // Only what was found. Invoices may be on their way to the reader at this moment
    await o.store.remove(tenant, { kind: 'look', of: row.id, number: 1 });
    await o.db.withTenant(tenant, (tx) =>
      tx.update(connections).set({ expiresAt: null }).where(eq(connections.id, row.id)),
    );
  }
  for (const { id } of removed) {
    await clearUnfinished(o, tenant, id, '', 10_000);
    const copies = await o.db.withTenant(tenant, (tx) =>
      tx.select({ id: snapshots.id }).from(snapshots).where(eq(snapshots.sourceId, id)),
    );
    for (const { id: snapshot } of copies) await o.store.removeCopy(tenant, snapshot);
    await o.db.withTenant(tenant, async (tx) => {
      // What was worked out from its rows goes too. Which columns it had stays, for the versions that used them
      const its = tx.select({ id: sourceTables.id }).from(sourceTables).where(eq(sourceTables.sourceId, id));
      for (const about of [matchCounts, nameLinks])
        await tx.delete(about).where(or(inArray(about.mainId, its), inArray(about.tableId, its)));
      await tx.update(sources).set({ clearedAt: sql`now()` }).where(eq(sources.id, id));
      await append(tx, tenant, {
        type: 'source.removed',
        text: `${many(copies.length, 'copy').replace('copys', 'copies')} deleted, 30 days after the source was removed`,
        ref: id,
      });
      await dropLater(tx, id, new Date());
    });
  }
}

/**
 * Whatever quotes rows and is only there for somebody to look at: uploads, sign-ins that were tried, what a stopped copy
 * found, and files of copies that were never finished. An erasure cannot look into all of them, so they go (FR-153).
 */
export async function forgetLooks(o: Tidying, tenant: Workspace): Promise<void> {
  const all = await o.db.withTenant(tenant, async (tx) => {
    // One that is about to be copied goes right after that, and the copy leaves out whoever was erased
    const waits = tx
      .select({ id: sql`${jobs.refs} ->> 'upload'` })
      .from(jobs)
      .where(and(eq(jobs.kind, 'copy'), eq(jobs.status, 'waiting'), sql`${jobs.refs} ? 'upload'`));
    const scored = tx
      .select({ id: batches.uploadId })
      .from(batches)
      .where(and(isNotNull(batches.uploadId), isNull(batches.result), isNull(batches.problem)));
    await tx
      .update(uploads)
      .set({ expiresAt: sql`now()` })
      .where(and(notInArray(uploads.id, waits), notInArray(uploads.id, scored)));
    await tx
      .update(connections)
      .set({ expiresAt: sql`now()` })
      .where(inArray(connections.status, ['ready', 'refused']));
    await tx
      .update(sources)
      .set({ status: 'failed', changed: null, problem: LOOK_AGAIN })
      .where(eq(sources.status, 'changed'));
    return tx.select({ id: sources.id }).from(sources).where(isNull(sources.clearedAt));
  });
  for (const { id } of all) {
    await o.store.removeLooks(tenant, id);
    await clearUnfinished(o, tenant, id, '', 10_000);
  }
  await tidyOne(o, tenant);
}
const LOOK_AGAIN: Refusal = {
  title: 'Look for the change again',
  text: 'What had changed in this source was forgotten, because a record was erased. Press “Sync now”, or “Replace the file” if it came from a file.',
};
