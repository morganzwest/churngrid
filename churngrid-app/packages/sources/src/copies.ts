import { crc32, zstdDecompressSync } from 'node:zlib';
import { MOST_PARTS, type Value } from '@churngrid/contract';
import type { Tenant } from '@churngrid/db';
import { type Item, Replaced, type Store } from '@churngrid/storage';
import { type FileMetaData, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';

export type Row = Record<string, Value>;

/** Where one table of a copy is kept. A part that did not change is still in the copy that first wrote it. */
export interface Place {
  table: string;
  /** Null when rows could not be split up by anything, and then no record can be asked for. */
  key: string | null;
  parts: { snapshot: string }[];
}

/** Which part a record is in. The reader works out the same in `copying.py`. */
export function partOf(record: string, parts: number): number {
  return ((crc32(Buffer.from(record.trim(), 'utf8')) >>> 0) % MOST_PARTS) % parts;
}

interface Open {
  bytes: number;
  /** Of this opening, so that nothing kept of a file is taken for a part of the one that replaced it. */
  number: number;
  until: number;
  meta: FileMetaData;
  read(from: number, to: number): Promise<ArrayBuffer>;
}
// The end of a file, where the list of its contents is. Enough for nearly every part in one go
const END = 256 * 1024;
const FIVE_MINUTES = 300_000;

/** Reads one record's rows out of a copy, without the rest of the table (section 11.2 of the plan). */
export class Copies {
  readonly #store: Store;
  readonly #most: number;
  readonly #open = new Map<string, Promise<Open>>();
  readonly #groups = new Map<string, Promise<ArrayBuffer>>();
  #held = 0;
  #opened = 0;

  /** `most` is how many bytes of recently used parts are kept in memory. */
  constructor(store: Store, most = 128 * 1024 * 1024) {
    this.#store = store;
    this.#most = most;
  }

  /** At most `most` rows, with only the columns asked for. A record that is not there has none. */
  async rows(
    tenant: Required<Tenant>,
    place: Place,
    record: string,
    options: { columns?: string[]; most?: number } = {},
  ): Promise<Row[]> {
    const wanted = record.trim();
    const { key } = place;
    if (!wanted || !key) return [];
    const { columns, most = 10_000 } = options;
    const chosen = columns && [...new Set([key, ...columns])];
    return this.#read(tenant, place, partOf(wanted, place.parts.length), most, chosen, { key, wanted });
  }

  /** A few rows, to show what a table looks like. */
  async some(tenant: Required<Tenant>, place: Place, most: number): Promise<Row[]> {
    for (const part of place.parts.keys()) {
      const rows = await this.#read(tenant, place, part, most);
      if (rows.length > 0) return rows;
    }
    return [];
  }

  /**
   * Two or three columns of every row, such as each ID with its name. A part at a time, so that no table is too large. Of
   * several copies of a table, a part that did not change between them comes once.
   */
  async *each(tenant: Required<Tenant>, places: Place | Place[], columns: string[]): AsyncGenerator<Row> {
    const seen = new Set<string>();
    for (const place of [places].flat())
      for (const [part, { snapshot }] of place.parts.entries()) {
        const name = `${snapshot} ${place.table} ${part}`;
        if (seen.has(name)) continue;
        seen.add(name);
        yield* await this.#read(tenant, place, part, Infinity, columns);
      }
  }

  /** What a scoring run wrote about one record: its answer, or with a table the rows that belong to it. */
  async ofRun(tenant: Required<Tenant>, of: { run: string; table?: string }, record: string, most = 1): Promise<Row[]> {
    const out: Row[] = [];
    for await (const rows of this.#rowsOf(
      tenant,
      { kind: 'run', ...of },
      { only: { key: 'record_id', wanted: record } },
    ))
      for (const row of rows) {
        out.push(row);
        if (out.length >= most) return out;
      }
    return out;
  }

  /**
   * All answers of a run, some thousands at a time and in the order of their IDs. Nothing about the file is remembered,
   * because a run that is tried again writes another one in its place.
   */
  allOfRun(tenant: Required<Tenant>, run: string, columns?: string[]): AsyncGenerator<Row[]> {
    return this.#rowsOf(tenant, { kind: 'run', run }, { columns, passing: true });
  }

  /** The answers to records that were sent together, in the order they came: all of them, or only some of the rows. */
  ofBatch(tenant: Required<Tenant>, batch: string, only?: { from: number; until: number }): AsyncGenerator<Row[]> {
    return this.#rowsOf(tenant, { kind: 'batch', batch, file: 'scores.parquet' }, { rows: only, passing: !only });
  }

  async #read(
    tenant: Required<Tenant>,
    place: Place,
    part: number,
    most: number,
    columns?: string[],
    only?: { key: string; wanted: string },
  ): Promise<Row[]> {
    const snapshot = place.parts[part]?.snapshot;
    if (!snapshot) return [];
    const out: Row[] = [];
    const item: Item = { kind: 'snapshot', snapshot, table: place.table, part };
    for await (const rows of this.#rowsOf(tenant, item, { columns, only }))
      for (const row of rows) {
        out.push(row);
        if (out.length >= most) return out;
      }
    return out;
  }

  /** `passing` is for whoever reads the whole of it once, so nothing of it is kept in memory. */
  async *#rowsOf(tenant: Required<Tenant>, item: Item, options: How): AsyncGenerator<Row[]> {
    const name = `${tenant.orgId}/${tenant.workspaceId}/${JSON.stringify(item)}`;
    let begun = false;
    try {
      for await (const rows of this.#rowsIn(tenant, item, name, options)) {
        begun = true;
        yield rows;
      }
    } catch (error) {
      // A record was erased from it since it was opened. Half of each would be neither
      if (!(error instanceof Replaced) || begun) throw error;
      this.#open.delete(name);
      yield* this.#rowsIn(tenant, item, name, options);
    }
  }

  async *#rowsIn(tenant: Required<Tenant>, item: Item, name: string, options: How): AsyncGenerator<Row[]> {
    // Whoever keeps nothing reads everything once
    const { columns, only, rows, passing = this.#most === 0 } = options;
    const file = await (passing
      ? this.#file(tenant, item)
      : this.#keep(this.#open, name, () => this.#file(tenant, item)));
    let rowStart = 0;
    for (const [number, group] of file.meta.row_groups.entries()) {
      const rowEnd = rowStart + Number(group.num_rows);
      const [first, last] = [Math.max(rowStart, rows?.from ?? 0), Math.min(rowEnd, rows?.until ?? rowEnd)];
      if (first < last && (!only || mayHold(group, only.key, only.wanted))) {
        const { from, to } = extent(group, passing ? columns : undefined);
        const read = () => file.read(from, to);
        const bytes = await (passing ? read() : this.#group(`${name}/${file.number}/${number}`, read));
        const found = await parquetReadObjects({
          file: { byteLength: to, slice: (start, end) => bytes.slice(start - from, (end ?? to) - from) },
          metadata: file.meta,
          rowStart: first,
          rowEnd: last,
          // Nothing at all, for a column that is blank on every row
          compressors: {
            ZSTD: (input, length) =>
              length ? zstdDecompressSync(input, { maxOutputLength: length }) : new Uint8Array(),
          },
          ...(columns ? { columns } : {}),
        });
        yield found.filter((row) => !only || row[only.key] === only.wanted).map(plain);
      }
      rowStart = rowEnd;
    }
  }

  /** What a reader needs before the rows: the key of the file and the list of its groups. */
  async #file(tenant: Tenant, item: Item): Promise<Open> {
    const { size, read } = await this.#store.open(tenant, item);
    const end = await read(Math.max(0, size - END), Math.min(size, END));
    const from = size - end.length;
    const slice = async (start: number, stop = size) =>
      exact(start >= from ? end.subarray(start - from, stop - from) : await read(start, stop - start));
    const meta = await parquetMetadataAsync({ byteLength: size, slice }, { initialFetchSize: Math.min(size, END) });
    return {
      bytes: end.length,
      number: ++this.#opened,
      until: Date.now() + FIVE_MINUTES,
      meta,
      read: async (start: number, stop: number) => exact(await read(start, stop - start)),
    };
  }

  async #group(name: string, read: () => Promise<ArrayBuffer>): Promise<ArrayBuffer> {
    const known = this.#groups.get(name);
    if (known) {
      // Moved to the end, so that the one used longest ago is always first
      this.#groups.delete(name);
      this.#groups.set(name, known);
      return known;
    }
    const reading = read();
    this.#groups.set(name, reading);
    try {
      const bytes = await reading;
      this.#held += bytes.byteLength;
      // What was erased from a file does not stay in memory, even if nobody asks for anything again
      setTimeout(() => this.#forget(name, bytes), FIVE_MINUTES).unref();
      for (const [other, held] of this.#groups) {
        if (this.#held <= this.#most || other === name) break;
        this.#forget(other, await held);
      }
      return bytes;
    } catch (error) {
      this.#groups.delete(name);
      throw error;
    }
  }

  #forget(name: string, bytes: ArrayBuffer): void {
    if (this.#groups.delete(name)) this.#held -= bytes.byteLength;
  }

  async #keep(map: Map<string, Promise<Open>>, name: string, make: () => Promise<Open>): Promise<Open> {
    const known = map.get(name);
    if (known) {
      const open = await known.catch(() => undefined);
      // Asked for again every few minutes, so that a key that was destroyed stops working here too
      if (open && open.until > Date.now()) return open;
      map.delete(name);
    }
    const making = make();
    map.set(name, making);
    // The end of a file says between which records each part of it is
    setTimeout(() => map.get(name) === making && map.delete(name), FIVE_MINUTES).unref();
    if (map.size > 2_000) map.delete(map.keys().next().value ?? '');
    making.catch(() => map.delete(name));
    return making;
  }
}

interface How {
  columns?: string[] | undefined;
  only?: { key: string; wanted: string } | undefined;
  rows?: { from: number; until: number } | undefined;
  passing?: boolean;
}
type Group = FileMetaData['row_groups'][number];

/** Whether the record could be in this group, from the first and last record written down for it. */
function mayHold(group: Group, key: string, record: string): boolean {
  const known = group.columns.find((c) => c.meta_data?.path_in_schema[0] === key)?.meta_data?.statistics;
  const { min_value: min, max_value: max } = known ?? {};
  if (typeof min !== 'string' || typeof max !== 'string') return true;
  const at = Buffer.from(record, 'utf8');
  // By bytes, as the reader sorted them. JavaScript would put some letters in another order
  return Buffer.compare(Buffer.from(min, 'utf8'), at) <= 0 && Buffer.compare(at, Buffer.from(max, 'utf8')) <= 0;
}

function extent(group: Group, columns?: string[]): { from: number; to: number } {
  let from = Number.POSITIVE_INFINITY;
  let to = 0;
  for (const { meta_data: about } of group.columns) {
    if (!about || (columns && !columns.includes(about.path_in_schema[0] ?? ''))) continue;
    const start = Number(about.dictionary_page_offset ?? about.data_page_offset);
    from = Math.min(from, start);
    to = Math.max(to, start + Number(about.total_compressed_size));
  }
  // A file without these columns has to say so itself
  return columns && to === 0 ? extent(group) : { from, to };
}

const exact = (bytes: Buffer): ArrayBuffer => new Uint8Array(bytes).buffer;

/** A day is written as 2026-12-26, and everything else as it is. */
function plain(row: Record<string, unknown>): Row {
  return Object.fromEntries(
    Object.entries(row).map(([name, value]) => [
      name,
      value instanceof Date ? value.toISOString().slice(0, 10) : ((value ?? null) as Value),
    ]),
  );
}
