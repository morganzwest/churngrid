import { type ColumnPlan, type ColumnType, Fault, newId, type Refusal } from '@churngrid/contract';
import { and, asc, desc, eq, isNull, ne, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { cancel, enqueue, job } from '@churngrid/queue';
import type { Copies, Row } from './copies.ts';
import { guessKeys } from './keys.ts';
import { type Manifest, placeOf, readManifest } from './manifest.ts';
import type { Parts, Workspace } from './parts.ts';
import { gone, lookOf, mine, wrong } from './uploads.ts';

const { sources, sourceTables, schemaVersions, snapshots, uploads } = schema;
type Source = typeof sources.$inferSelect;
const COPIES_SHOWN = 20;

/** What somebody chose in the preview. */
export interface Chosen {
  name: string | null;
  columns: { name: string; type: ColumnType; writing: ColumnPlan['writing']; keep: boolean }[];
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
  skipped: number;
  shortened: number;
}
export interface SourcePage extends Omit<SourceRow, 'tables'> {
  tables: SourceTable[];
  copies: { id: string; number: number; at: Date; rows: number; shape: number; fingerprint: string }[];
  shapes: { number: number; change: string; person: string; at: Date }[];
}

/** Everything the console asks about sources. */
export class Sources {
  readonly #o: Pick<Parts, 'db' | 'store'>;
  readonly #copies: Copies;
  constructor(o: Pick<Parts, 'db' | 'store'>, copies: Copies) {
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
      return { base: await row(tx, source, copies[0]), tables, shapes, copies };
    });
    const last = found.copies[0];
    // The columns as they are in the copy that is in use, or as they were chosen when there is none yet
    const shape = found.shapes.find((s) => s.number === last?.shape) ?? found.shapes[0];
    const tables = await Promise.all(
      found.tables.map(async (t) => {
        const kept = last?.tables[t.id];
        const manifest = kept && (await readManifest(this.#o.store, tenant, t.id, kept.at));
        const some = manifest ? await this.#copies.some(tenant, placeOf(manifest), 50) : [];
        return table(t, shape?.tables[t.id] ?? [], manifest, some);
      }),
    );
    return {
      ...found.base,
      tables,
      copies: found.copies.map((c) => ({
        id: c.id,
        number: c.number,
        at: c.takenAt,
        rows: c.rows,
        shape: c.shape,
        fingerprint: Buffer.from(c.fingerprint).toString('hex'),
      })),
      shapes: found.shapes.map((s) => ({ number: s.number, change: s.change, person: s.person, at: s.createdAt })),
    };
  }

  /** The last of the four moves: the tables are chosen and the source has a name (FR-32). The first copy starts. */
  async add(tenant: Workspace, form: { upload: string; name: string; tables: Chosen[] }): Promise<{ id: string }> {
    const name = nameOf(form.name);
    const upload = await this.#in(tenant, (tx) => mine(tx, tenant, form.upload));
    if (upload.status !== 'ready') throw new Fault('not-allowed', 'This file cannot be used. Add it again.');
    const found = await lookOf(this.#o, tenant, upload);
    if (form.tables.length === 0) throw wrong('tables', 'Choose at least one table.');
    const chosen = form.tables.map((t) => {
      const known = found.tables.find((f) => f.name === t.name);
      // The names come from what was found in the file, never from the person (FR-36)
      const same = known?.columns.map((c) => c.name).join('\n') === t.columns.map((c) => c.name).join('\n');
      if (!known || !same || form.tables.filter((o) => o.name === t.name).length > 1)
        throw new Fault('the-form-has-problems', 'These are not the tables of this file. Add it again.');
      if (!t.columns.some((c) => c.keep))
        throw wrong('tables', `Keep at least one column${known.name ? ` of “${known.name}”` : ''}.`);
      return { id: newId('table'), label: known.name ?? stem(upload.name), known, columns: t.columns };
    });
    const keys = guessKeys(
      chosen.map((t) => ({
        columns: t.columns.map((c, i) => ({ ...c, unique: t.known.columns[i]?.unique ?? false })),
      })),
    );
    const id = newId('source');
    const { orgId, workspaceId } = tenant;
    await this.#in(tenant, async (tx) => {
      const made = await tx
        .insert(sources)
        .values({ id, orgId, workspaceId, kind: 'file', name, detail: upload.name })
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
      await this.#take(tx, tenant, upload.id, id);
      await append(tx, tenant, {
        type: 'source.added',
        text: `Source added, ${many(chosen.length, 'table')}`,
        ref: id,
        detail: { kind: 'file', tables: chosen.length, columns },
      });
    });
    return { id };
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
      const free = await tx
        .update(sources)
        .set({ status: 'syncing', problem: null })
        .where(and(eq(sources.id, form.id), ne(sources.status, 'syncing'), isNull(sources.removedAt)))
        .returning({ id: sources.id });
      if (!free[0]) throw new Fault('not-allowed', 'This source is being copied. Wait until it has finished.');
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
    await this.#in(tenant, async (tx) => {
      const source = await here(tx, id);
      await tx.update(sources).set({ removedAt: sql`now()` }).where(eq(sources.id, id));
      if (source.jobId) await cancel(tx, source.jobId);
      await append(tx, tenant, {
        type: 'source.removed',
        text: 'Source removed. Its copies are deleted in 30 days',
        ref: id,
      });
    });
  }

  /** The upload now belongs to the source, and is deleted once it has been copied. */
  async #take(tx: Tx, tenant: Workspace, upload: string, source: string, more: { as?: string | null } = {}) {
    const taken = await tx
      .update(uploads)
      .set({ status: 'used', expiresAt: sql`now() + interval '24 hours'` })
      .where(and(eq(uploads.id, upload), eq(uploads.status, 'ready')))
      .returning({ id: uploads.id });
    if (!taken[0]) throw new Fault('not-allowed', 'This file was already used. Add it again.');
    const jobId = await enqueue(tx, tenant, { kind: 'copy', refs: { source, upload, ...more }, mostTries: 4 });
    await tx.update(sources).set({ jobId }).where(eq(sources.id, source));
  }
  #in<T>(tenant: Workspace, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#o.db.withTenant(tenant, work);
  }
}

export const many = (n: number, word: string) => `${n.toLocaleString('en-GB')} ${word}${n === 1 ? '' : 's'}`;
const taken = () => wrong('name', 'Another source already has this name.');
function nameOf(given: string): string {
  const name = given.trim();
  if (!name) throw wrong('name', 'Enter a name.');
  if (name.length > 120) throw wrong('name', 'Use at most 120 characters.');
  return name;
}
const stem = (file: string) => file.replace(/\.[A-Za-z0-9]{1,8}$/, '') || file;
async function here(tx: Tx, id: string): Promise<Source> {
  const [source] = await tx
    .select()
    .from(sources)
    .where(and(eq(sources.id, id), isNull(sources.removedAt)));
  if (!source) throw gone();
  return source;
}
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
): SourceTable {
  return {
    id: t.id,
    label: t.label,
    key: t.key,
    rows: manifest?.rows ?? null,
    skipped: manifest?.skipped ?? 0,
    shortened: manifest?.shortened ?? 0,
    leftOut: columns.filter((c) => !c.keep).map((c) => c.name),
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
