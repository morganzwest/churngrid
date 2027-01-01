import {
  APPROVED,
  type ColumnPlan,
  type ColumnType,
  Fault,
  isApproved,
  isBooks,
  isFetched,
  newId,
  PORTS,
  type Refusal,
  type Sight,
} from '@churngrid/contract';
import { and, asc, count, desc, eq, inArray, isNull, ne, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { over } from '@churngrid/notifications';
import { cancel, hurry, job } from '@churngrid/queue';
import { mapsOf, usedOf } from '@churngrid/settings';
import { NoSuchFile } from '@churngrid/storage';
import { busy, claim, copy, copyNow, EVERY, type Every, nextDue } from './begin.ts';
import { type Decision, include, inWords, readChange, settle, type TableChange } from './changes.ts';
import { type Connection, forget, foundIn, myConnection } from './connections.ts';
import type { Copies, Row } from './copies.ts';
import { guessKeys } from './keys.ts';
import { type Manifest, placeOf, readManifest } from './manifest.ts';
import type { Parts, Workspace } from './parts.ts';
import { needsSomebody } from './problems.ts';
import { lookOf, mine, useUpload } from './uploads.ts';
import { gone, wrong } from './wrong.ts';

const { connections, recordChanges, sources, sourceTables, schemaVersions, snapshots, uploads } = schema;
type Source = typeof sources.$inferSelect;
type Table = typeof sourceTables.$inferSelect;
type Changed = NonNullable<Source['changed']>;
const COPIES_SHOWN = 20;

/** What somebody chose in the preview. */
export interface Chosen {
  name: string | null;
  columns: { name: string; type: ColumnType; writing: ColumnPlan['writing']; keep: boolean }[];
  /** That the rows its sign-in may see will do. It has to be said of a table that others may be hidden in. */
  partly?: boolean | undefined;
}
export interface SourceRow {
  id: string;
  kind: Source['kind'];
  name: string;
  detail: string;
  status: Source['status'];
  problem: Refusal | null;
  progress: number;
  tables: string[];
  rows: number | null;
  copy: number | null;
  syncedAt: Date | null;
}
export interface SourceTable {
  id: string;
  label: string;
  rows: number | null;
  key: string | null;
  columns: {
    name: string;
    type: ColumnType;
    blank: number | null;
    distinct: number | null;
    more: boolean;
    misfits: number;
    examples: string[];
  }[];
  leftOut: string[];
  /** New in the source, and not copied. */
  added: { name: string; type: ColumnType; personal: boolean }[];
  /** Why the last copy may not have every row. */
  sight: Sight | null;
  skipped: number;
  shortened: number;
  /** Rows that the source still has of records that were erased here. */
  blocked: number;
  /** How many of them are only like one by their ID, and can be let in under Privacy. */
  alike: number;
  /** Records that other systems sent something about that no copy has replaced yet. */
  later: number;
  /** Which questions use it in their data map, and which columns they cannot do without (6.4). */
  usedBy: { goal: string; question: string; columns: string[] }[];
}
export interface SourcePage extends Omit<SourceRow, 'tables'> {
  every: Every;
  /** Null when nothing is planned, also because something has to be put right first. */
  dueAt: Date | null;
  /** Nothing can be copied until somebody approves it again, or pastes another link. */
  ended: boolean;
  /** The table that is not copied until somebody says that the rows its sign-in may see will do. */
  hidden: string | null;
  /** What has to be settled before it is copied again. */
  change: { id: string; tables: ({ id: string; label: string } & TableChange)[] } | null;
  tables: SourceTable[];
  copies: { id: string; number: number; at: Date; rows: number; shape: number; fingerprint: string; erased: number }[];
  shapes: { number: number; change: string; person: string; at: Date }[];
}

/** Everything the console asks about sources. */
export class Sources {
  readonly #o: Pick<Parts, 'db' | 'store' | 'vault' | 'approvals'>;
  readonly #copies: Copies;
  constructor(o: Pick<Parts, 'db' | 'store' | 'vault' | 'approvals'>, copies: Copies) {
    this.#o = o;
    this.#copies = copies;
  }

  async list(tenant: Workspace): Promise<{ sources: SourceRow[] }> {
    return this.#in(tenant, async (tx) => {
      const all = await tx.select().from(sources).where(isNull(sources.removedAt)).orderBy(asc(sources.createdAt));
      const tables = await tx.select().from(sourceTables).orderBy(asc(sourceTables.position));
      const last = await tx
        .selectDistinctOn([snapshots.sourceId])
        .from(snapshots)
        .orderBy(snapshots.sourceId, desc(snapshots.number));
      const rows = [];
      for (const s of all)
        rows.push({
          ...(await row(
            tx,
            s,
            last.find((l) => l.sourceId === s.id),
          )),
          tables: tables.filter((t) => t.sourceId === s.id).map((t) => t.label),
        });
      return { sources: rows };
    });
  }

  async one(tenant: Workspace, id: string): Promise<SourcePage> {
    const found = await this.#in(tenant, async (tx) => {
      const source = await here(tx, id);
      const tables = await tables_(tx, id);
      const shapes = await tx
        .select()
        .from(schemaVersions)
        .where(eq(schemaVersions.sourceId, id))
        .orderBy(desc(schemaVersions.number));
      const copies = await tx
        .select()
        .from(snapshots)
        .where(eq(snapshots.sourceId, id))
        .orderBy(desc(snapshots.number))
        .limit(COPIES_SHOWN);
      const uses = await usesIn(tx, tables);
      const later = await tx
        .select({ table: recordChanges.tableId, records: count() })
        .from(recordChanges)
        .where(
          inArray(
            recordChanges.tableId,
            tables.map((t) => t.id),
          ),
        )
        .groupBy(recordChanges.tableId);
      return { source, base: await row(tx, source, copies[0]), tables, shapes, copies, uses, later };
    });
    const { kind, every, dueAt, changed } = found.source;
    const last = found.copies[0];
    // The columns as they are in the copy that is in use, or as they were chosen when there is none yet
    const shape = found.shapes.find((s) => s.number === last?.shape) ?? found.shapes[0];
    const tables = await Promise.all(
      found.tables.map(async (t) => {
        const kept = last?.tables[t.id];
        const manifest = kept && (await readManifest(this.#o.store, tenant, t.id, kept.at));
        const some = manifest ? await this.#copies.some(tenant, placeOf(manifest), 50) : [];
        return {
          ...table(t, shape?.tables[t.id] ?? [], manifest, some),
          later: found.later.find((l) => l.table === t.id)?.records ?? 0,
          usedBy: found.uses.get(t.id) ?? [],
        };
      }),
    );
    return {
      ...found.base,
      every,
      dueAt,
      ended: needsSomebody(kind, found.source.problem),
      hidden: hiddenTable(found.source, found.tables)?.id ?? null,
      change:
        changed &&
        (await this.#changes(tenant, id, changed, found.tables).then(
          (tables) => ({ id: changed.job, tables }),
          (error) => {
            // The next copy began at this moment, and there is nothing to settle any more
            if (error instanceof NoSuchFile) return null;
            throw error;
          },
        )),
      tables,
      copies: found.copies.map((c) => ({
        id: c.id,
        number: c.number,
        at: c.takenAt,
        rows: c.rows,
        shape: c.shape,
        fingerprint: Buffer.from(c.fingerprint).toString('hex'),
        erased: c.erased.length,
      })),
      shapes: found.shapes.map((s) => ({ number: s.number, change: s.change, person: s.person, at: s.createdAt })),
    };
  }

  async #changes(tenant: Workspace, id: string, changed: Changed, tables: Table[]) {
    return Promise.all(
      changed.tables.map(async ({ id: table, number }) => ({
        id: table,
        label: tables.find((t) => t.id === table)?.label ?? '',
        ...(await readChange(this.#o.store, tenant, id, number)),
      })),
    );
  }

  /** The last of the four moves: the tables are chosen and the source has a name (FR-32). The first copy starts. */
  async add(
    tenant: Workspace,
    form: ({ upload: string } | { connection: string }) & { name: string; tables: Chosen[] },
  ): Promise<{ id: string }> {
    const name = nameOf(form.name);
    const from =
      'upload' in form ? await this.#file(tenant, form.upload) : await this.#database(tenant, form.connection);
    const { found } = from;
    if (form.tables.length === 0) throw wrong('tables', 'Choose at least one table.');
    const chosen = form.tables.map((t) => {
      const known = found.tables.find((f) => f.name === t.name);
      // The names come from what was found in the file, never from the person (FR-36)
      const same = known?.columns.map((c) => c.name).join('\n') === t.columns.map((c) => c.name).join('\n');
      if (!known || !same || form.tables.filter((o) => o.name === t.name).length > 1)
        throw new Fault('the-form-has-problems', 'These are not the tables that were found. Add the source again.');
      if (!t.columns.some((c) => c.keep))
        throw wrong('tables', `Keep at least one column${known.name ? ` of “${known.name}”` : ''}.`);
      const partly = known.sight === 'part';
      if (partly && !t.partly)
        throw wrong(
          'tables',
          `Some rows of “${known.name}” may be hidden from this sign-in. Say that the rows it sees will do, or leave the table out.`,
        );
      return {
        id: newId('table'),
        label: known.name ?? (from.kind === 'link' ? name : stem(from.detail)),
        known,
        columns: t.columns,
        partly,
      };
    });
    const keys = guessKeys(
      chosen.map((t) => ({
        name: t.known.name,
        columns: t.columns.map((c, i) => ({ ...c, unique: t.known.columns[i]?.unique ?? false })),
      })),
    );
    const id = newId('source');
    const { orgId, workspaceId } = tenant;
    await this.#in(tenant, async (tx) => {
      const made = await tx
        .insert(sources)
        .values({
          id,
          orgId,
          workspaceId,
          kind: from.kind,
          name,
          detail: from.detail,
          ...(from.kind === 'file' ? {} : { every: 'day' as const, dueAt: nextDue('day') }),
        })
        .onConflictDoNothing()
        .returning({ id: sources.id });
      if (!made[0]) throw taken();
      await tx.insert(sourceTables).values(
        chosen.map((t, position) => ({
          id: t.id,
          orgId,
          workspaceId,
          sourceId: id,
          position,
          name: t.known.name,
          label: t.label,
          key: keys[position] ?? null,
          partly: t.partly,
        })),
      );
      const columns = chosen.reduce((n, t) => n + t.columns.filter((c) => c.keep).length, 0);
      await tx.insert(schemaVersions).values({
        orgId,
        workspaceId,
        sourceId: id,
        number: 1,
        tables: Object.fromEntries(
          chosen.map((t) => [t.id, t.columns.map(({ name, type, writing, keep }) => ({ name, type, writing, keep }))]),
        ),
        change: `First shape: ${many(chosen.length, 'table')}, ${many(columns, 'column')}`,
        person: tenant.actor.id,
      });
      await from.take(tx, id);
      await append(tx, tenant, {
        type: 'source.added',
        text: `Source added, ${many(chosen.length, 'table')}`,
        ref: id,
        detail: { kind: from.kind, tables: chosen.length, columns },
      });
    });
    return { id };
  }

  async #file(tenant: Workspace, id: string) {
    const upload = await this.#in(tenant, (tx) => mine(tx, tenant, id));
    if (upload.status !== 'ready') throw new Fault('not-allowed', 'This file cannot be used. Add it again.');
    return {
      kind: 'file' as const,
      detail: upload.name,
      found: await lookOf(this.#o, tenant, upload),
      take: (tx: Tx, source: string) => this.#take(tx, tenant, upload.id, source),
    };
  }

  async #database(tenant: Workspace, id: string) {
    const row = await this.#in(tenant, (tx) => myConnection(tx, tenant, id));
    if (row.status !== 'ready') throw new Fault('not-allowed', 'This connection has not been tested yet.');
    return {
      kind: row.kind,
      detail: where(row),
      company: row.username,
      found: await foundIn(this.#o, tenant, id),
      take: (tx: Tx, source: string) => this.#use(tx, tenant, row, source),
    };
  }

  /** The connection now belongs to the source. What the first look found is deleted soon after. */
  async #use(tx: Tx, tenant: Workspace, row: Connection, source: string) {
    const used = await tx
      .update(connections)
      .set({ status: 'used', expiresAt: sql`now()` })
      .where(and(eq(connections.id, row.id), eq(connections.status, 'ready')))
      .returning({ id: connections.id });
    if (!used[0]) throw new Fault('not-allowed', 'This connection was already used. Test it again.');
    await tx.update(sources).set({ connectionId: row.id }).where(eq(sources.id, source));
    await copy(tx, tenant, source);
  }

  /** Copies the tables again, now. Two copies of one source are never made at once (FR-45). */
  async sync(tenant: Workspace, id: string): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const source = await here(tx, id);
      if (source.kind === 'file') throw gone();
      // It is waiting to try again, and somebody does not want to wait
      if (source.status === 'syncing' && source.problem && source.jobId && (await hurry(tx, source.jobId))) return;
      await copyNow(tx, tenant, id);
    });
  }

  /** How often it is copied by itself (FR-45). */
  async schedule(tenant: Workspace, form: { id: string; every: Every }): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const source = await held(tx, form.id);
      if (source.kind === 'file') throw gone();
      if (source.every === form.every) return;
      // All invoices come every time, and each service only takes so many calls in a day
      if (isBooks(source.kind) && form.every === 'hour')
        throw wrong('every', 'An accounting system is copied once a day at most.');
      // While something has to be put right first, nothing is planned
      const paused = source.every !== 'hand' && !source.dueAt;
      await tx
        .update(sources)
        .set({ every: form.every, dueAt: paused || source.status === 'changed' ? null : nextDue(form.every) })
        .where(eq(sources.id, form.id));
      await append(tx, tenant, {
        type: 'source.changed',
        text: `Schedule changed from ${EVERY[source.every]} to ${EVERY[form.every]}`,
        ref: form.id,
        detail: { before: source.every, after: form.every },
      });
    });
  }

  /** Every change to the columns gets its answer at once, and then the copy goes on (FR-47). */
  async settle(
    tenant: Workspace,
    form: { id: string; change: string; tables: (Decision & { id: string })[] },
  ): Promise<void> {
    const { changed, tables, shape } = await this.#in(tenant, async (tx) => ({
      changed: (await here(tx, form.id)).changed,
      tables: await tables_(tx, form.id),
      shape: await shapeOf(tx, form.id),
    }));
    if (changed?.job !== form.change) throw settledAlready();
    const found = await this.#changes(tenant, form.id, changed, tables);
    const next: Record<string, ColumnPlan[]> = { ...shape.tables };
    const keys = new Map<string, string | null>();
    const accept: Record<string, string[]> = {};
    const words: string[] = [];
    for (const change of found) {
      const table = tables.find((t) => t.id === change.id);
      const chosen = form.tables.filter((t) => t.id === change.id);
      if (!table || !chosen[0] || chosen[1]) throw wrong('changes', 'Say what happened in every table that changed.');
      const { name, key, label } = table;
      const done = settle(label, { name, key, columns: shape.tables[table.id] ?? [] }, change, chosen[0]);
      next[table.id] = done.columns;
      if (done.key !== key) keys.set(table.id, done.key);
      if (done.accepted.length > 0) accept[table.id] = done.accepted;
      words.push(...done.words);
    }
    await this.#in(tenant, async (tx) => {
      const source = await held(tx, form.id);
      if (source.changed?.job !== form.change || source.status !== 'changed') throw settledAlready();
      for (const [id, key] of keys) await tx.update(sourceTables).set({ key }).where(eq(sourceTables.id, id));
      if (words.length > 0) await newShape(tx, tenant, form.id, next, words);
      await append(tx, tenant, {
        type: 'source.changed',
        text: `Changed columns settled in ${many(found.length, 'table')}`,
        ref: form.id,
        detail: { changes: words.length },
      });
      const { upload, as } = changed;
      const [file] = upload
        ? await tx
            .select({ id: uploads.id })
            .from(uploads)
            .where(and(eq(uploads.id, upload), sql`${uploads.expiresAt} > now() + interval '1 hour'`))
        : [];
      if (source.kind === 'file' && !file) {
        const problem = {
          title: 'The change is settled',
          text: 'The file itself is no longer here. Press “Replace the file” and choose it once more.',
        };
        await tx.update(sources).set({ status: 'failed', changed: null, problem }).where(eq(sources.id, form.id));
        return;
      }
      await copyNow(tx, tenant, form.id, {
        accept,
        ...(upload ? { upload } : {}),
        ...(as === undefined ? {} : { as }),
      });
    });
  }

  /** Copies columns too that turned up later (FR-46). A file is only here while it is read, so that waits for the next. */
  async include(tenant: Workspace, form: { id: string; table: string; columns: string[] }): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const source = await held(tx, form.id);
      const table = (await tables_(tx, form.id)).find((t) => t.id === form.table);
      const shape = await shapeOf(tx, form.id);
      const chosen = table?.added.filter((a) => form.columns.includes(a.name)) ?? [];
      if (!table || chosen.length === 0 || chosen.length !== form.columns.length) throw gone();
      if (source.status === 'syncing') throw busy();
      if (source.status === 'changed') throw new Fault('not-allowed', 'Settle the change first.');
      const { columns, words } = include(shape.tables[table.id] ?? [], chosen);
      await newShape(tx, tenant, form.id, { ...shape.tables, [table.id]: columns }, words);
      await tx
        .update(sourceTables)
        .set({ added: table.added.filter((a) => !chosen.includes(a)) })
        .where(eq(sourceTables.id, table.id));
      await append(tx, tenant, {
        type: 'source.changed',
        text: `${many(chosen.length, 'new column')} copied from now on`,
        ref: form.id,
      });
      if (source.kind !== 'file') await copyNow(tx, tenant, form.id);
    });
  }

  /** Copies a table although rows of it may be hidden from the sign-in, because somebody has said that the others will do. */
  async partly(tenant: Workspace, form: { id: string; table: string }): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const source = await held(tx, form.id);
      const table = hiddenTable(source, await tables_(tx, form.id));
      if (!table || table.id !== form.table) throw gone();
      // The last copy may hold rows that are hidden now, so every row is asked for
      await tx.update(sourceTables).set({ partly: true, synced: null }).where(eq(sourceTables.id, table.id));
      await append(tx, tenant, {
        type: 'source.changed',
        text: 'A table is copied from now on although rows of it may be hidden',
        ref: form.id,
        detail: { table: table.id },
      });
      await copyNow(tx, tenant, form.id);
    });
  }

  /** Another address, or the sign-in entered again (FR-34). It must hold the same tables. */
  async reconnect(tenant: Workspace, form: { id: string; connection: string }): Promise<void> {
    const next = await this.#database(tenant, form.connection);
    const after = await this.#in(tenant, async (tx) => {
      const source = await here(tx, form.id);
      if (source.kind !== next.kind) throw gone();
      const [old] = await tx
        .select()
        .from(connections)
        .where(eq(connections.id, source.connectionId ?? ''));
      if (old && isApproved(old.kind) && old.username !== next.company)
        throw new Fault(
          'not-allowed',
          `This source is “${old.database}” in ${APPROVED[old.kind]}, and you approved “${next.detail}”. Connect the same ${old.kind === 'sheets' ? 'sheet' : 'company'}, or add the other one as a source of its own.`,
        );
      const tables = await tables_(tx, form.id);
      const lost = tables.find((t) => !next.found.tables.some((f) => f.name === t.name));
      if (lost)
        throw source.kind === 'sheets'
          ? wrong(
              'link',
              `This sheet has no tab called “${lost.label}” that can be read. Give the tab its old name back in Google Sheets, or show it again. Then connect again.`,
            )
          : source.kind === 'link'
            ? wrong('link', `The file at this link has no table called “${lost.label}”. Use a link to the same table.`)
            : wrong('database', `There is no table called “${lost.label}” here that the sign-in may read.`);
      await claim(tx, form.id);
      await tx.update(sources).set({ detail: next.detail }).where(eq(sources.id, form.id));
      // It may be another database, where the last copy says nothing about what has changed. Another sign-in may see fewer
      // rows than the one that somebody said would do
      await tx.update(sourceTables).set({ synced: null, partly: false }).where(eq(sourceTables.sourceId, form.id));
      // What somebody corrected in the first preview goes on (FR-180). The rows above the headings may have gone, though,
      // and then most columns are found without that. Above the right row there may be one with a few of the same names
      if (old && isFetched(old.kind)) {
        const shape = await shapeOf(tx, form.id);
        const found = tables.every((t) => {
          const now = next.found.tables.find((f) => f.name === t.name)?.columns ?? [];
          const copied = shape.tables[t.id]?.filter((c) => c.keep) ?? [];
          const same = copied.filter((c) => now.some((n) => n.name === (c.called ?? c.name)));
          return same.length * 2 > copied.length;
        });
        const { encoding } = old.choices;
        const clear = next.found.encoding !== 'windows-1252' && !next.found.unread;
        const choices = !found ? old.choices : encoding && !clear ? { encoding } : {};
        await tx.update(connections).set({ choices }).where(eq(connections.id, form.connection));
      }
      await next.take(tx, form.id);
      const after = old && (await forget(this.#o, tx, tenant, old));
      await append(tx, tenant, {
        type: 'source.changed',
        text: isApproved(source.kind)
          ? `${APPROVED[source.kind]} connected again`
          : source.kind === 'link'
            ? 'Link changed'
            : 'Sign-in changed',
        ref: form.id,
      });
      return after;
    });
    // Somebody else may have approved it now. The approval before is given back, unless it is the same one over there
    await after?.();
  }

  /** A newer version of the same file. Its columns are compared with the last ones while it is copied. */
  async replace(tenant: Workspace, form: { id: string; upload: string }): Promise<void> {
    const { upload, tables } = await this.#in(tenant, async (tx) => {
      const source = await here(tx, form.id);
      if (source.kind !== 'file') throw gone();
      return { upload: await mine(tx, tenant, form.upload), tables: await tables_(tx, form.id) };
    });
    if (upload.status !== 'ready') throw new Fault('not-allowed', 'This file cannot be used. Add it again.');
    const found = await lookOf(this.#o, tenant, upload);
    // One table is the same one, whatever its sheet is called now
    const single = tables.length === 1 && found.tables.length === 1;
    const lost = tables.find((t) => !found.tables.some((f) => f.name === t.name));
    if (lost && !single) throw wrong('file', `This file has no table called “${lost.label}”.`);
    await this.#in(tenant, async (tx) => {
      const changed = await claim(tx, form.id);
      // The file that raised a question is not needed any more, because this one takes its place
      if (changed?.upload)
        await tx.update(uploads).set({ expiresAt: sql`now()` }).where(eq(uploads.id, changed.upload));
      await this.#take(tx, tenant, upload.id, form.id, single ? { as: found.tables[0]?.name ?? null } : {});
    });
  }

  async rename(tenant: Workspace, form: { id: string; name: string }): Promise<void> {
    const name = nameOf(form.name);
    await this.#in(tenant, async (tx) => {
      const source = await here(tx, form.id);
      if (source.name === name) return;
      const [same] = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(and(sql`lower(${sources.name}) = lower(${name})`, ne(sources.id, form.id), isNull(sources.removedAt)));
      if (same) throw taken();
      await tx.update(sources).set({ name }).where(eq(sources.id, form.id));
      await append(tx, tenant, { type: 'source.changed', text: 'Source renamed', ref: form.id });
    });
  }

  /** Out of sight at once. Its copies are deleted 30 days later (FR-48). */
  async remove(tenant: Workspace, id: string): Promise<void> {
    const after = await this.#in(tenant, async (tx) => {
      const source = await here(tx, id);
      const [use] = [...(await usesIn(tx, await tables_(tx, id))).values()].flat();
      if (use)
        throw new Fault(
          'not-allowed',
          `The data map of “${use.question}” uses this source. Change the map first, and then remove the source.`,
        );
      await tx.update(sources).set({ removedAt: sql`now()`, connectionId: null }).where(eq(sources.id, id));
      if (source.jobId) await cancel(tx, source.jobId);
      await over(tx, id);
      // What other systems sent about its records counts nowhere any more, and nobody would find it to erase it
      const its = tx.select({ id: sourceTables.id }).from(sourceTables).where(eq(sourceTables.sourceId, id));
      await tx.delete(recordChanges).where(inArray(recordChanges.tableId, its));
      // What was waiting to be settled quotes rows, and so does its file
      if (source.changed) await this.#o.store.removeLooks(tenant, id);
      if (source.changed?.upload)
        await tx.update(uploads).set({ expiresAt: sql`now()` }).where(eq(uploads.id, source.changed.upload));
      const [connection] = await tx
        .select()
        .from(connections)
        .where(eq(connections.id, source.connectionId ?? ''));
      // The copies stay for a while, and the password does not
      const after = connection && (await forget(this.#o, tx, tenant, connection));
      await append(tx, tenant, {
        type: 'source.removed',
        text: 'Source removed. Its copies are deleted in 30 days',
        ref: id,
      });
      return after;
    });
    await after?.();
  }

  /** The upload now belongs to the source, and is deleted once it has been copied. */
  async #take(tx: Tx, tenant: Workspace, upload: string, source: string, more: { as?: string | null } = {}) {
    await useUpload(tx, upload);
    await copy(tx, tenant, source, { upload, ...more });
  }
  #in<T>(tenant: Workspace, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#o.db.withTenant(tenant, work);
  }
}

/** Only maps that are saved count. A draft is not used for anything yet. */
async function usesIn(tx: Tx, tables: Table[]): Promise<Map<string, SourceTable['usedBy']>> {
  const maps = await mapsOf(tx);
  const uses = (table: string) =>
    maps.flatMap(({ goal, saved }) => {
      const columns = saved && usedOf(saved, table);
      return columns ? [{ goal: goal.id, question: goal.question.name, columns }] : [];
    });
  return new Map(tables.map((t) => [t.id, uses(t.id)]));
}

async function shapeOf(tx: Tx, id: string) {
  const [shape] = await tx
    .select()
    .from(schemaVersions)
    .where(eq(schemaVersions.sourceId, id))
    .orderBy(desc(schemaVersions.number))
    .limit(1);
  if (!shape) throw new Error('A source without a shape');
  return shape;
}
async function newShape(
  tx: Tx,
  { orgId, workspaceId, actor }: Workspace,
  id: string,
  tables: Record<string, ColumnPlan[]>,
  words: string[],
): Promise<void> {
  const number = (await shapeOf(tx, id)).number + 1;
  await tx
    .insert(schemaVersions)
    .values({ orgId, workspaceId, sourceId: id, number, tables, change: inWords(words), person: actor.id });
}
const settledAlready = () =>
  new Fault('not-allowed', 'Somebody has settled this already, or the source has changed again. Look at it once more.');

export const many = (n: number, word: string) => `${n.toLocaleString('en-GB')} ${word}${n === 1 ? '' : 's'}`;
const taken = () => wrong('name', 'Another source already has this name.');
function nameOf(given: string): string {
  const name = given.trim();
  if (!name) throw wrong('name', 'Enter a name.');
  if (name.length > 120) throw wrong('name', 'Use at most 120 characters.');
  return name;
}
const where = (c: Connection) => {
  if (isApproved(c.kind) || c.kind === 'link') return c.database;
  if (c.kind === 's3') return `s3://${c.database}/${c.folder}`.slice(0, 300);
  if (c.kind === 'hubspot') return `${c.username} (account ${c.database})`.slice(0, 300);
  return `${c.host}${c.port === PORTS[c.kind] ? '' : `:${c.port}`} / ${c.database}`.slice(0, 300);
};
const stem = (file: string) => file.replace(/\.[A-Za-z0-9]{1,8}$/, '') || file;
/** For whoever is about to change it. Two people at once then take turns. */
async function held(tx: Tx, id: string): Promise<Source> {
  await tx.select({ id: sources.id }).from(sources).where(eq(sources.id, id)).for('update');
  return here(tx, id);
}
async function here(tx: Tx, id: string): Promise<Source> {
  const [source] = await tx
    .select()
    .from(sources)
    .where(and(eq(sources.id, id), isNull(sources.removedAt)));
  if (!source) throw gone();
  return source;
}
const hiddenTable = ({ status, problem }: Source, tables: Table[]) =>
  status === 'failed' ? tables.find((t) => !t.partly && t.id === problem?.table) : undefined;
const tables_ = (tx: Tx, id: string) =>
  tx.select().from(sourceTables).where(eq(sourceTables.sourceId, id)).orderBy(asc(sourceTables.position));

async function row(tx: Tx, s: Source, last: typeof snapshots.$inferSelect | undefined) {
  const { id, kind, name, detail, status, problem, syncedAt } = s;
  const progress = status === 'syncing' && s.jobId ? ((await job(tx, s.jobId))?.progress ?? 0) : 0;
  return {
    id,
    kind,
    name,
    detail,
    status,
    problem,
    progress,
    rows: last?.rows ?? null,
    copy: last?.number ?? null,
    syncedAt,
  };
}

function table(
  t: typeof sourceTables.$inferSelect,
  columns: ColumnPlan[],
  manifest: Manifest | undefined,
  some: Row[],
): Omit<SourceTable, 'later' | 'usedBy'> {
  return {
    id: t.id,
    label: t.label,
    key: t.key,
    rows: manifest?.rows ?? null,
    sight: t.sight,
    skipped: manifest?.skipped ?? 0,
    shortened: manifest?.shortened ?? 0,
    blocked: manifest?.blocked ?? 0,
    alike: manifest?.alike ?? 0,
    leftOut: columns.filter((c) => !c.keep).map((c) => c.name),
    added: t.added.map(({ name, type, personal }) => ({ name, type, personal })),
    columns: columns
      .filter((c) => c.keep)
      .map(({ name, type }) => {
        const known = manifest?.columns.find((c) => c.name === name);
        const values = some.flatMap((r) => (r[name] === null || r[name] === undefined ? [] : [shown(r[name])]));
        return {
          name,
          type,
          blank: known?.blank ?? null,
          distinct: known?.distinct ?? null,
          more: known?.more ?? false,
          misfits: manifest?.misfits.find((m) => m.column === name)?.count ?? 0,
          examples: [...new Set(values)].slice(0, 3),
        };
      }),
  };
}
const shown = (value: string | number | boolean) =>
  typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value).slice(0, 80);
