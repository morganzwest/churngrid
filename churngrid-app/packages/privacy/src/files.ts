import {
  type DatasetEraseRequest,
  DatasetEraseResult,
  type EraseRequest,
  EraseResult,
  type Meant,
  MOST_FILES,
  type TraceRequest,
  TraceResult,
  type Value,
} from '@churngrid/contract';
import { asc, type Db, eq, isNull, schema } from '@churngrid/db';
import type { Work } from '@churngrid/queue';
import { dayOf, type WithEngine } from '@churngrid/recipes';
import {
  askReader,
  askService,
  type Manifest,
  ofCopy,
  ofTable,
  readManifest,
  type Workspace,
} from '@churngrid/sources';
import type { Item } from '@churngrid/storage';
import { meantTogether } from './reach.ts';

const { schemaVersions, snapshots, sources } = schema;
const HOUR = 3600;
/** `keeper` is a connection of its own. Only it may change what is otherwise never changed (FR-153). */
export type WithKeeper = WithEngine & {
  keeper: Db;
  /** What a restore may not undo, written down outside the database (issue 3). */
  notes?: { write(): Promise<void> };
};
type Part = Manifest['parts'][number];
export interface Kept {
  item: Item;
  /** How many rows it should have. Null for one that nobody counted. */
  rows: number | null;
}
/** The list of parts of one table, as one copy wrote it. Many copies can share a list, and many lists a part. */
export interface Held {
  at: string;
  manifest: Manifest;
}

export async function some<T, R>(all: T[], work: (one: T) => Promise<R>, atOnce = 16): Promise<R[]> {
  const out: R[] = [];
  for (let from = 0; from < all.length; from += atOnce)
    out.push(...(await Promise.all(all.slice(from, from + atOnce).map(work))));
  return out;
}

/** Every copy that still has its files, oldest first. */
export const copiesOf = (db: Db, tenant: Workspace) =>
  db.withTenant(tenant, async (tx) =>
    (
      await tx
        .select({ copy: snapshots })
        .from(snapshots)
        .innerJoin(sources, eq(sources.id, snapshots.sourceId))
        .where(isNull(sources.clearedAt))
        .orderBy(asc(snapshots.takenAt))
    ).map((r) => r.copy),
  );
export type Copy = Awaited<ReturnType<typeof copiesOf>>[number];

export const heldOf = (o: WithEngine, tenant: Workspace, copies: Copy[], table: string): Promise<Held[]> =>
  some([...new Set(copies.flatMap((c) => c.tables[table]?.at ?? []))], async (at) => ({
    at,
    manifest: await readManifest(o.store, tenant, table, at),
  }));

const placeOf = (part: Part, at: number) => `${part.snapshot} ${at}`;
/**
 * Each part once, however many copies share it. Where their lists do not say the same, an earlier try stopped between
 * them. The larger number is of before, so the reader sees that the file has changed and says what it holds now.
 */
export function partsOf(held: Held[]): Kept[] {
  const all = new Map<string, Kept>();
  for (const { manifest } of held)
    for (const [i, part] of manifest.parts.entries()) {
      const rows = Math.max(part.rows, all.get(placeOf(part, i))?.rows ?? 0);
      all.set(placeOf(part, i), {
        item: { kind: 'snapshot', snapshot: part.snapshot, table: manifest.table, part: i },
        rows,
      });
    }
  return [...all.values()];
}

/** Each part once, the oldest first, with the days of the first and the last copy that has it. */
export function partsWithDays(copies: Copy[], table: string, held: Held[]): { item: Item; from: string; to: string }[] {
  const all = new Map<string, { item: Item; from: string; to: string }>();
  for (const copy of copies)
    for (const [i, part] of (held.find((h) => h.at === copy.tables[table]?.at)?.manifest.parts ?? []).entries()) {
      const to = dayOf(copy.takenAt);
      const item = { kind: 'snapshot', snapshot: part.snapshot, table, part: i } as const;
      all.set(placeOf(part, i), { item, from: all.get(placeOf(part, i))?.from ?? to, to });
    }
  return [...all.values()];
}

/** The values of some rows in some columns of their table, and which of them any other row has as well. */
export async function trace(
  o: WithEngine,
  work: Work,
  files: Kept[],
  asked: Pick<TraceRequest, 'meant' | 'columns'>,
): Promise<{ rows: number; own: Meant[]; shared: Meant[] }> {
  const once = async (known: Meant[]) => {
    const all: TraceResult[] = [];
    for (let from = 0; from < files.length; from += MOST_FILES) {
      const parts = await some(files.slice(from, from + MOST_FILES), (f) => o.store.pass(work.tenant, f.item, HOUR));
      all.push(TraceResult.parse(await askReader(o, work, { do: 'trace', parts, known, ...asked }, () => {})));
    }
    const merged = (which: 'own' | 'shared') =>
      meantTogether(...all.map((r) => r[which])).filter((m) => m.exact.length + m.tidy.length > 0);
    return { rows: all.reduce((n, r) => n + r.rows, 0), own: merged('own'), shared: merged('shared') };
  };
  const { rows, own } = await once([]);
  return { rows, own, shared: own.length > 0 ? (await once(own)).shared : [] };
}

export interface Erased {
  files: EraseResult['files'];
  told: Map<string, string[]>;
  /** What answers about notes in the rows are kept under. */
  notes: string[];
  shown: Record<string, Value>[];
  /** There are more different rows than are shown. */
  cut: boolean;
}
/** Looks for the rows in some files, or takes them out of each, in its own place. */
export async function rowsIn(
  o: WithEngine,
  work: Work,
  files: Kept[],
  asked: { key: string | null; meant: Meant[]; tell?: string[]; notes?: string[]; show?: number; erase?: boolean },
): Promise<Erased> {
  const { tenant } = work;
  const { key, meant, tell = [], notes = [], show = 0, erase = false } = asked;
  const out: Erased = { files: [], told: new Map(tell.map((t) => [t, []])), notes: [], shown: [], cut: false };
  if (meant.length === 0) return out;
  const known = new Set<string>();
  // An answer has a largest size, so rows that are wanted come from a few files at a time
  const most = show > 0 ? 16 : MOST_FILES;
  for (let from = 0; from < files.length; from += most) {
    const group = files.slice(from, from + most);
    const passes = await some(group, (f) => o.store.pass(tenant, f.item, HOUR));
    const into = erase
      ? await o.store.passesToWrite(
          tenant,
          group.map((f) => f.item),
          HOUR,
          { replace: true },
        )
      : [];
    const input: EraseRequest = {
      do: 'erase',
      files: group.flatMap(({ rows }, i) => {
        const file = passes[i];
        return file ? [{ file, into: into[i] ?? null, rows }] : [];
      }),
      key,
      meant,
      ...{ tell, notes },
      show: Math.max(0, show - out.shown.length),
    };
    const result = EraseResult.parse(await askReader(o, work, input, () => {}));
    out.files.push(...result.files);
    for (const { row } of result.shown) {
      const text = JSON.stringify(row);
      if (!known.has(text)) out.shown.push(row);
      known.add(text);
    }
    out.cut ||= result.cut || (show > 0 && input.show === 0 && result.files.some((f) => f.erased > 0));
    out.notes.push(...result.notes);
    for (const { column, values } of result.told)
      out.told.set(column, [...new Set([...(out.told.get(column) ?? []), ...values])]);
  }
  return out;
}

/**
 * Takes the rows out of every copy of a table: new files in the same places, new lists of parts, and new fingerprints.
 * Gives how many rows went, and how many copies had some. A try before this one may have done a part of it, and counts.
 */
export async function eraseTable(
  o: WithKeeper,
  work: Work,
  request: string,
  table: string,
  meant: Meant[],
): Promise<{ rows: number; copies: number }> {
  const { tenant } = work;
  const copies = await copiesOf(o.db, tenant);
  const held = await heldOf(o, tenant, copies, table);
  const now = new Map<string, Part>();
  let rows = 0;
  // Two versions of a source can be split up by other columns
  for (const key of new Set(held.map((h) => h.manifest.key))) {
    const group = partsOf(held.filter((h) => h.manifest.key === key));
    const { files } = await rowsIn(o, work, group, { key, meant, erase: true });
    for (const [i, { item, rows: before }] of group.entries()) {
      const file = files[i];
      if (item.kind !== 'snapshot' || !file?.fingerprint) continue;
      const part = { snapshot: item.snapshot, fingerprint: file.fingerprint, rows: file.rows };
      now.set(placeOf(part, item.part), part);
      rows += (before ?? 0) - file.rows;
    }
  }
  const changed = held.flatMap(({ at, manifest }) => {
    const parts = manifest.parts.map((p, i) => now.get(placeOf(p, i)) ?? p);
    return parts.some((p, i) => p !== manifest.parts[i]) ? [{ at, manifest: withParts(manifest, parts) }] : [];
  });
  await some(changed, ({ at, manifest }) =>
    o.store.write(tenant, { kind: 'manifest', snapshot: at, table }, Buffer.from(JSON.stringify(manifest)), {
      replace: true,
    }),
  );
  // The lists that this try found as they should be may have been written by one that stopped before it got here
  const right = new Map([...held, ...changed].map((h) => [h.at, h.manifest]));
  const shapes = await o.db.withTenant(tenant, (tx) => tx.select().from(schemaVersions));
  let marked = 0;
  await o.keeper.withTenant(tenant, async (tx) => {
    for (const copy of copies) {
      const mine = copy.tables[table];
      const list = mine && right.get(mine.at);
      const shape = shapes.find((s) => s.sourceId === copy.sourceId && s.number === copy.shape)?.tables[table];
      if (!mine || !list || !shape) continue;
      const fingerprint = ofTable(shape, list.parts);
      if (fingerprint === mine.fingerprint && list.rows === mine.rows) continue;
      const tables = { ...copy.tables, [table]: { ...mine, rows: list.rows, fingerprint } };
      const all = Object.values(tables).reduce((n, t) => n + t.rows, 0);
      await tx
        .update(snapshots)
        .set({
          ...{ tables, rows: all, fingerprint: ofCopy(tables) },
          erased: [...new Set([...copy.erased, request])],
        })
        .where(eq(snapshots.id, copy.id));
      marked++;
    }
  });
  return { rows, copies: marked };
}
/** What is said about the columns stays as it was counted, as far as it still can be true. */
export function withParts(manifest: Manifest, parts: Part[]): Manifest {
  const rows = parts.reduce((n, p) => n + p.rows, 0);
  return {
    ...manifest,
    parts,
    rows,
    // The source may still have them, and whoever copies only what is new has to know how many
    blocked: manifest.blocked + manifest.rows - rows,
    no_key: Math.min(manifest.no_key, rows),
    columns: manifest.columns.map((c) => ({
      ...c,
      blank: Math.min(c.blank, rows),
      distinct: Math.min(c.distinct, rows),
    })),
  };
}

export async function eraseDataset(o: WithEngine, work: Work, dataset: string, ids: string[]) {
  const item = { kind: 'dataset', dataset } as const;
  const [into] = await o.store.passesToWrite(work.tenant, [item], HOUR, { replace: true });
  if (!into) throw new Error('The pass was not made');
  const input: DatasetEraseRequest = { do: 'erase', file: await o.store.pass(work.tenant, item, HOUR), into, ids };
  return DatasetEraseResult.parse(
    await askService(o.engine, o.tokens, work, { for: 'engine', kind: 'prepare' }, input, () => {}),
  );
}
