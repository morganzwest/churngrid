import { createHash } from 'node:crypto';
import {
  type ColumnPlan,
  CopyResult,
  type FileProfile,
  LookResult,
  MOST_PARTS,
  newId,
  type Refusal,
} from '@churngrid/contract';
import { and, asc, desc, eq, isNull, lte, ne, schema, sql } from '@churngrid/db';
import { Busy } from '@churngrid/egress';
import { append } from '@churngrid/ledger';
import { CannotDo, type Handler, type Json, NotYet, type Work } from '@churngrid/queue';
import { many } from './catalogue.ts';
import { type Manifest, readManifest } from './manifest.ts';
import type { Parts, Workspace } from './parts.ts';
import { removeUpload } from './uploads.ts';

const { jobs, sources, sourceTables, schemaVersions, snapshots, uploads } = schema;
const HOUR = 3600;
/** Longer than any job may take, because the parts are written at its end. */
const PASS = 2 * HOUR;

/** Asks the reader for one thing. A place that is taken is waited for. */
async function ask(o: Parts, work: Work, input: object, progress: (percent: number) => void): Promise<unknown> {
  const { id, tenant, signal } = work;
  const token = o.tokens.job(
    { for: 'reader', job: id, org: tenant.orgId, workspace: tenant.workspaceId, kind: 'read' },
    HOUR,
  );
  const event = await o.reader.job(token, input, { signal, progress }).catch((error) => {
    throw error instanceof Busy ? new NotYet() : error;
  });
  if (event.type === 'done') return event.result;
  // Something went wrong over there. This counts as a try, so that it does not go on for ever
  if (event.again) throw new Error('The reader failed');
  throw new CannotDo(event.problem ?? 'The file could not be read.');
}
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
    if (found) await write(o, tenant, { kind: 'look', upload: id, number }, found);
    return {
      save: async (tx) => {
        await tx
          .update(uploads)
          .set(found ? { status: 'ready' } : { status: 'refused', problem: refused ?? UNREADABLE })
          .where(and(eq(uploads.id, id), eq(uploads.look, number)));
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
};
type Outcome = { done: Done } | { refused: Refusal } | { missing: string[] };

/** Copies every table of a source out of an upload (FR-44). */
const copy = (o: Parts): Handler => ({
  async run(work) {
    const { tenant, refs } = work;
    const id = text(refs.source);
    const from = await load(o, tenant, id, text(refs.upload));
    const { upload, last } = from;
    const { snapshot } = await work.stage('start', async () => {
      await clearUnfinished(o, tenant, id, work.id);
      return { snapshot: newId('snapshot') };
    });
    const file = await o.store.pass(tenant, { kind: 'upload', upload: upload.id }, PASS);
    const tables: Record<string, Done> = {};
    for (const [i, table] of from.tables.entries()) {
      const outcome = await work.stage<Outcome>(table.id, () =>
        copyTable(o, work, {
          snapshot,
          table: { id: table.id, key: table.key, name: 'as' in refs ? (refs.as as string | null) : table.name },
          file,
          choices: upload.choices,
          columns: from.shape.tables[table.id] ?? [],
          before: last?.tables[table.id]?.at,
          progress: (percent) => work.progress((100 * i + percent) / from.tables.length),
        }),
      );
      if ('done' in outcome) {
        tables[table.id] = outcome.done;
        continue;
      }
      // One table that cannot be copied means no copy at all. The last good one stays in use (FR-45)
      await o.store.removeCopy(tenant, snapshot);
      const missing = 'missing' in outcome ? outcome.missing : [];
      const problem = 'refused' in outcome ? outcome.refused : gone(table.label, missing);
      return {
        save: async (tx) => {
          await tx
            .update(sources)
            .set({ status: missing.length ? 'changed' : 'failed', problem })
            .where(eq(sources.id, id));
          await append(tx, tenant, {
            type: 'source.failed',
            text: missing.length
              ? 'Copying stopped, because the columns have changed'
              : `Copying failed: ${problem.title}`,
            ref: id,
          });
        },
      };
    }
    const same =
      last?.shape === from.shape.number && Object.entries(tables).every(([t, d]) => last.tables[t]?.at === d.at);
    const rows = Object.values(tables).reduce((n, t) => n + t.rows, 0);
    return {
      result: { same, rows },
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
            fingerprint: hash(Object.entries(tables).map(([t, d]) => [t, d.fingerprint])),
            tables,
          });
        await tx
          .update(sources)
          .set({ status: 'ok', problem: null, syncedAt: sql`now()`, detail: upload.name })
          .where(eq(sources.id, id));
        // It has done its work, so it does not stay for the rest of the day
        await tx.update(uploads).set({ expiresAt: sql`now()` }).where(eq(uploads.id, upload.id));
        await append(tx, tenant, {
          type: 'source.synced',
          text: same ? 'Synced. Nothing had changed' : `Copy v${number} made, ${many(rows, 'row')}`,
          ref: id,
          detail: { copy: number, rows },
        });
      },
    };
  },
  async stopped(tx, tenant, how, problem, refs) {
    const id = text(refs.source);
    const stopped = await tx
      .update(sources)
      .set({
        status: 'failed',
        problem: { title: 'The last copy was not finished', text: (problem ?? 'It was stopped.').slice(0, 400) },
      })
      .where(and(eq(sources.id, id), isNull(sources.removedAt)))
      .returning({ id: sources.id });
    if (stopped[0])
      await append(tx, tenant, {
        type: 'source.failed',
        text: how === 'cancelled' ? 'Copying was stopped' : 'Copying failed',
        ref: id,
      });
  },
});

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

async function load(o: Parts, tenant: Workspace, id: string, uploadId: string) {
  return o.db.withTenant(tenant, async (tx) => {
    const [source] = await tx
      .select()
      .from(sources)
      .where(and(eq(sources.id, id), isNull(sources.removedAt)));
    if (!source) throw new CannotDo('This source was removed.');
    const [upload] = await tx.select().from(uploads).where(eq(uploads.id, uploadId));
    if (!upload) throw new CannotDo('The file is no longer here. Add it again.');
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
    return { source, upload, tables, shape, last };
  });
}

async function copyTable(
  o: Parts,
  work: Work,
  a: {
    snapshot: string;
    table: { id: string; key: string | null; name: string | null };
    file: object;
    choices: object;
    columns: ColumnPlan[];
    before: string | undefined;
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
  const { copied, shape, refused } = CopyResult.parse(
    await ask(
      o,
      work,
      {
        do: 'copy',
        file: a.file,
        choices: a.choices,
        table: table.name,
        plan: {
          columns,
          key: table.key,
          last: last.map((p) => p.fingerprint),
          parts: await o.store.passesToWrite(tenant, items, PASS),
        },
      },
      a.progress,
    ),
  );
  if (refused) return { refused };
  if (!copied) return { missing: shape?.missing ?? [] };
  const parts = copied.parts.map((p, i) => {
    const from = p.size === null ? last[i]?.snapshot : snapshot;
    if (!from) throw new Error('A part is in no copy');
    return { snapshot: from, fingerprint: p.fingerprint, rows: p.rows };
  });
  const kept = columns.filter((c) => c.keep).map((c) => [c.name, c.type]);
  const fingerprint = hash([kept, parts.map((p) => p.fingerprint)]).toString('hex');
  if (a.before !== undefined && copied.parts.every((p) => p.size === null) && parts.length === last.length)
    return { done: { rows: copied.rows, fingerprint, at: a.before } };
  const { rows, no_key, skipped, shortened, misfits } = copied;
  const manifest: Manifest = {
    table: table.id,
    key: table.key,
    rows,
    columns: copied.columns,
    no_key,
    skipped,
    shortened,
    misfits,
    parts,
  };
  await write(o, tenant, { kind: 'manifest', snapshot, table: table.id }, manifest);
  return { done: { rows, fingerprint, at: snapshot } };
}

/** Files of copies that were never finished. Nothing refers to them, but they hold rows. */
async function clearUnfinished(o: Parts, tenant: Workspace, source: string, except: string, most = 20): Promise<void> {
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

export const handlers = (o: Parts): Record<string, Handler> => ({ look: look(o), copy: copy(o) });

/** Deletes uploads after a day, and the copies of a source 30 days after it was removed (FR-48). */
export async function tidy(o: Pick<Parts, 'db' | 'store'>, signal: AbortSignal): Promise<void> {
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
    const { old, removed } = await o.db.withTenant(tenant, async (tx) => ({
      old: await tx.select().from(uploads).where(lte(uploads.expiresAt, sql`now()`)).limit(100),
      removed: await tx
        .select({ id: sources.id })
        .from(sources)
        .where(and(lte(sources.removedAt, sql`now() - interval '30 days'`), isNull(sources.clearedAt))),
    }));
    for (const upload of old) await removeUpload(o, tenant, upload);
    for (const { id } of removed) {
      await clearUnfinished(o as Parts, tenant, id, '', 10_000);
      const copies = await o.db.withTenant(tenant, (tx) =>
        tx.select({ id: snapshots.id }).from(snapshots).where(eq(snapshots.sourceId, id)),
      );
      for (const { id: snapshot } of copies) await o.store.removeCopy(tenant, snapshot);
      await o.db.withTenant(tenant, async (tx) => {
        await tx.update(sources).set({ clearedAt: sql`now()` }).where(eq(sources.id, id));
        await append(tx, tenant, {
          type: 'source.removed',
          text: `${many(copies.length, 'copy').replace('copys', 'copies')} deleted, 30 days after the source was removed`,
          ref: id,
        });
      });
    }
  }
}
