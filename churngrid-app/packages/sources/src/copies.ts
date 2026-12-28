import { crc32, zstdDecompressSync } from 'node:zlib';
import { MOST_PARTS, type Value } from '@churngrid/contract';
import type { Tenant } from '@churngrid/db';
import type { Store } from '@churngrid/storage';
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

  /** Two or three columns of every row, such as each ID with its name. A part at a time, so that no table is too large. */
  async *each(tenant: Required<Tenant>, place: Place, columns: string[]): AsyncGenerator<Row> {
    for (const part of place.parts.keys()) yield* await this.#read(tenant, place, part, Infinity, columns);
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
    const name = `${tenant.orgId}/${tenant.workspaceId}/${snapshot}/${place.table}/${part}`;
    const file = await this.#file(tenant, name, { kind: 'snapshot', snapshot, table: place.table, part });
    const out: Row[] = [];
    let rowStart = 0;
    for (const [number, group] of file.meta.row_groups.entries()) {
      const rowEnd = rowStart + Number(group.num_rows);
      if (!only || mayHold(group, only.key, only.wanted)) {
        const { from, to } = extent(group);
        const bytes = await this.#group(`${name}/${number}`, () => file.read(from, to));
        const found = await parquetReadObjects({
          file: { byteLength: to, slice: (start, end) => bytes.slice(start - from, (end ?? to) - from) },
          metadata: file.meta,
          rowStart,
          rowEnd,
          // Nothing at all, for a column that is blank on every row
          compressors: {
            ZSTD: (input, length) =>
              length ? zstdDecompressSync(input, { maxOutputLength: length }) : new Uint8Array(),
          },
          ...(columns ? { columns } : {}),
        });
        for (const row of found) {
          if (only && row[only.key] !== only.wanted) continue;
          out.push(plain(row));
          if (out.length >= most) return out;
        }
      }
      rowStart = rowEnd;
    }
    return out;
  }

  /** What a reader needs before the rows: the key of the file and the list of its groups. */
  #file(tenant: Tenant, name: string, item: Parameters<Store['open']>[1]): Promise<Open> {
    return this.#keep(this.#open, name, async () => {
      const { size, read } = await this.#store.open(tenant, item);
      const end = await read(Math.max(0, size - END), Math.min(size, END));
      const from = size - end.length;
      const slice = async (start: number, stop = size) =>
        exact(start >= from ? end.subarray(start - from, stop - from) : await read(start, stop - start));
      const meta = await parquetMetadataAsync({ byteLength: size, slice }, { initialFetchSize: Math.min(size, END) });
      return {
        bytes: end.length,
        until: Date.now() + FIVE_MINUTES,
        meta,
        read: async (start: number, stop: number) => exact(await read(start, stop - start)),
      };
    });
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
      for (const [other, held] of this.#groups) {
        if (this.#held <= this.#most || other === name) break;
        this.#groups.delete(other);
        this.#held -= (await held).byteLength;
      }
      return bytes;
    } catch (error) {
      this.#groups.delete(name);
      throw error;
    }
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
    if (map.size > 2_000) map.delete(map.keys().next().value ?? '');
    making.catch(() => map.delete(name));
    return making;
  }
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

function extent(group: Group): { from: number; to: number } {
  let from = Number.POSITIVE_INFINITY;
  let to = 0;
  for (const { meta_data: about } of group.columns) {
    if (!about) continue;
    const start = Number(about.dictionary_page_offset ?? about.data_page_offset);
    from = Math.min(from, start);
    to = Math.max(to, start + Number(about.total_compressed_size));
  }
  return { from, to };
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
