import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { firstVersions } from './anchors.ts';
import { HEADER } from './format.ts';

const AT_ONCE = 8;
/** Some shares keep the time of a file to two seconds only, so less than that is no difference. */
const CLOSE = 2000;
async function each<T>(all: Iterable<T>, work: (one: T) => Promise<void>): Promise<void> {
  const waiting = all[Symbol.iterator]();
  const lane = async () => {
    for (let next = waiting.next(); !next.done; next = waiting.next()) await work(next.value);
  };
  // All to their ends, so that nothing is still being written when the caller hears of a fault
  const done = await Promise.allSettled(Array.from({ length: AT_ONCE }, lane));
  for (const one of done) if (one.status === 'rejected') throw one.reason;
}
interface Known {
  size: number;
  at: number;
  /** Of a bucket where only the first version counts. */
  id?: string;
}
const missing = (error: NodeJS.ErrnoException) => {
  // Anything else, such as a share that is gone, must not look like an empty folder
  if (error.code !== 'ENOENT') throw error;
  return [];
};
/** The name in the bucket of a file in the folder, or nothing for a file that this program did not write. */
function keyOf(path: string): string | undefined {
  try {
    const key = path.split(sep).map(decodeURIComponent).join('/');
    return isSafe(key) && inFolder(key) === path ? key : undefined;
  } catch {
    return undefined;
  }
}
/** A name with `..` in it would lead out of the folder. */
const isSafe = (key: string) => key.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
/** Each part by itself, because a colon is not allowed on every disk. */
const inFolder = (key: string) => join(...key.split('/').map(encodeURIComponent));

/** Time in a name that every file system takes. Names sort by it. */
export const stamp = (at: Date) => at.toISOString().replaceAll(':', '-');
export const stamped = (name: string) => new Date(name.replace(/T(\d\d)-(\d\d)-/, 'T$1:$2:'));

/**
 * A second copy of a bucket in an ordinary folder. Files are copied as they are, encrypted, so whoever has the folder
 * can read none of them. One that was deleted moves to `removed/` and stays there until backups expire.
 */
export class Mirror {
  readonly #o: { s3: S3Client; bucket: string; folder: string; locked?: boolean };
  /** What is in the folder, by its name in the bucket. */
  #known: Map<string, Known> | undefined;
  /** `locked` is a bucket where only the first of each name counts, so a later one or a deletion changes nothing here. */
  constructor(options: { s3: S3Client; bucket: string; folder: string; locked?: boolean }) {
    this.#o = options;
  }
  #place(key: string, under = 'kept'): string {
    return join(this.#o.folder, under, inFolder(key));
  }
  /** `tidy` also removes what was only half written when the program stopped. */
  async #list(under: string, tidy = false): Promise<Map<string, Known>> {
    const root = join(this.#o.folder, under);
    const found = new Map<string, Known>();
    await each(await readdir(root, { recursive: true, withFileTypes: true }), async (entry) => {
      if (!entry.isFile()) return;
      const path = join(entry.parentPath, entry.name);
      if (entry.name.endsWith('.part')) {
        if (tidy) await rm(path);
        return;
      }
      const key = keyOf(relative(root, path));
      if (key === undefined) return;
      const { size, mtimeMs } = await stat(path);
      found.set(key, { size, at: mtimeMs });
    });
    return found;
  }
  async #get(Key: string, more: { Range?: string; VersionId?: string } = {}): Promise<Readable> {
    const { Body } = await this.#o.s3.send(new GetObjectCommand({ Bucket: this.#o.bucket, Key, ...more }));
    return Body as Readable;
  }
  /** Every file begins with random bytes of its own, so the same start means the same file. */
  async #same(key: string): Promise<boolean> {
    const start = Buffer.concat(await (await this.#get(key, { Range: `bytes=0-${HEADER - 1}` })).toArray());
    const file = await open(this.#place(key));
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(HEADER), 0, HEADER, 0);
      return start.equals(buffer.subarray(0, bytesRead));
    } finally {
      await file.close();
    }
  }
  async #remove(key: string, at: Date): Promise<void> {
    const to = this.#place(key, join('removed', stamp(at)));
    await mkdir(dirname(to), { recursive: true });
    await rename(this.#place(key), to);
    this.#known?.delete(key);
  }

  /** What is in the bucket now. */
  async #there(): Promise<Map<string, Known>> {
    if (this.#o.locked) return firstVersions(this.#o.s3, this.#o.bucket);
    const there = new Map<string, Known>();
    let next: string | undefined;
    do {
      const page = await this.#o.s3.send(
        new ListObjectsV2Command({ Bucket: this.#o.bucket, ...(next ? { ContinuationToken: next } : {}) }),
      );
      for (const { Key, Size = 0, LastModified } of page.Contents ?? [])
        if (Key) there.set(Key, { size: Size, at: LastModified?.getTime() ?? 0 });
      next = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (next);
    return there;
  }
  /**
   * Copies what is new and sets aside what is gone. `at` is when this round began. `refused` counts names that
   * ChurnGrid never gives and that no folder can take, and `kept` all that are here now.
   */
  async round(at: Date): Promise<{ copied: number; removed: number; refused: number; kept: number }> {
    await mkdir(join(this.#o.folder, 'kept'), { recursive: true });
    this.#known ??= await this.#list('kept', true);
    const known = this.#known;
    const there = await this.#there();
    let [copied, removed, refused] = [0, 0, 0];
    await each([...known.keys()], async (key) => {
      if (there.has(key) || this.#o.locked) return;
      await this.#remove(key, at);
      removed++;
    });
    await each(there, async ([key, { size, at: changed, id }]) => {
      if (!isSafe(key)) {
        refused++;
        return;
      }
      const mine = known.get(key);
      if (mine && (this.#o.locked || (mine.size === size && Math.abs(mine.at - changed) < CLOSE))) return;
      const place = this.#place(key);
      if (mine) {
        // Restoring gives every file a new time. One that was deleted and written again is another file
        if (mine.size === size && (await this.#same(key))) {
          await utimes(place, new Date(), new Date(changed));
          known.set(key, { size, at: changed });
          return;
        }
        await this.#remove(key, at);
      }
      await mkdir(dirname(place), { recursive: true });
      try {
        await pipeline(
          await this.#get(key, id ? { VersionId: id } : {}),
          createWriteStream(`${place}.part`, { flush: true }),
        );
      } catch (error) {
        await rm(`${place}.part`, { force: true });
        // Deleted since it was listed, so there is nothing to keep
        if ((error as Error).name === 'NoSuchKey') return;
        throw error;
      }
      await utimes(`${place}.part`, new Date(), new Date(changed));
      await rename(`${place}.part`, place);
      known.set(key, { size, at: changed });
      copied++;
    });
    return { copied, removed, refused, kept: known.size };
  }
  /** The next round looks what is in the folder, in place of remembering it. */
  lookAgain(): void {
    this.#known = undefined;
  }

  /** Forgets what was deleted before then. */
  async expire(before: Date): Promise<void> {
    const removed = join(this.#o.folder, 'removed');
    for (const name of await readdir(removed).catch(missing))
      if (stamped(name) < before) await rm(join(removed, name), { recursive: true, force: true });
  }

  /** Where each file of that moment is, the ones deleted since included. */
  async #asOf(at: Date): Promise<Map<string, string>> {
    const names = await readdir(join(this.#o.folder, 'removed')).catch(missing);
    const found = new Map<string, string>();
    // From the newest to the oldest, so that of two files with one name the one of that moment is left
    const later = names.filter((name) => stamped(name) > at).sort();
    for (const under of ['kept', ...later.reverse().map((name) => join('removed', name))])
      for (const key of (await this.#list(under)).keys()) found.set(key, this.#place(key, under));
    return found;
  }
  /** The last file by name, up to `last`. */
  async newest(last: string): Promise<{ key: string; path: string } | undefined> {
    const names = [...(await this.#list('kept')).keys()].filter((key) => key <= last);
    const key = names.sort().at(-1);
    return key === undefined ? undefined : { key, path: this.#place(key) };
  }
  /**
   * Puts everything of that moment into an empty bucket, or up to the name `last`. Later ones are set aside then, because
   * they are of a time that no longer counts. `lock` says until when nobody may change a file.
   */
  async back(at: Date, { last, lock }: { last?: string; lock?: (key: string) => Date } = {}): Promise<number> {
    const all = [...(await this.#asOf(at))].filter(([key]) => last === undefined || key <= last);
    await each(all, async ([Key, path]) => {
      await new Upload({
        client: this.#o.s3,
        params: {
          Bucket: this.#o.bucket,
          Key,
          Body: createReadStream(path),
          ...(lock
            ? { ChecksumAlgorithm: 'SHA256', ObjectLockMode: 'COMPLIANCE', ObjectLockRetainUntilDate: lock(Key) }
            : {}),
        },
      }).done();
    });
    const now = new Date();
    if (last !== undefined)
      for (const key of (await this.#list('kept')).keys()) if (key > last) await this.#remove(key, now);
    return all.length;
  }
}
