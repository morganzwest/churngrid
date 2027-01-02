import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';

/** What is written down outside the database, so that going back to a backup cannot undo it. */
export const NOTE_KINDS = [
  'erasure',
  'member-in',
  'member-removed',
  'member-suspended',
  'key-open',
  'key-closed',
  'token-open',
  'token-closed',
  'deletion-asked',
  'deletion-cancelled',
  'deletion-begun',
] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
/** The kinds that stop somebody from getting in. */
export const isShutOut = (kind: NoteKind): boolean =>
  kind === 'member-removed' || kind === 'member-suspended' || kind === 'key-closed' || kind === 'token-closed';

/**
 * All that can be read of a note without the key of its organisation, and after that key was destroyed: its number, when
 * it was written, whose it is, of what kind, and the ID of the request if it is an erasure.
 */
export interface NoteName {
  /** Counted without a gap over the whole installation, so that one that is lost is missed. */
  number: number;
  at: Date;
  org: string;
  kind: NoteKind;
  request: string | null;
}
const NOTES = 'notes/';
/** The highest number that was given, so that the newest ones cannot be lost without anybody knowing. */
const LAST = 'last';
/** There when a restore found no list at all, and until whoever runs ChurnGrid has said to go on without it. */
const MISSING = 'missing';
const digits = (n: number) => String(n).padStart(12, '0');
const SHAPE = /^(\d{12})\.(\d{8}T\d{6}Z)\.(org_[0-9A-Z]{26})\.([a-z-]+)(?:\.(prq_[0-9A-Z]{26}))?$/;

/** The whole name is part of the key that opens the note, so none can pass for another one. */
export const nameOfNote = ({ number, at, org, kind, request }: NoteName): string =>
  `${digits(number)}.${at.toISOString().replace(/[-:]|\.\d+/g, '')}.${org}.${kind}${request ? `.${request}` : ''}`;
export function readNoteName(name: string): NoteName | undefined {
  const [, number, at, org, kind, request] = SHAPE.exec(name) ?? [];
  if (!number || !at || !org || !(NOTE_KINDS as readonly string[]).includes(kind ?? '')) return undefined;
  const written = new Date(at.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
  if (Number.isNaN(written.getTime())) return undefined;
  return { number: Number(number), at: written, org, kind: kind as NoteKind, request: request ?? null };
}

const isNot = (error: unknown) =>
  error instanceof S3ServiceException && (error.name === 'NoSuchKey' || error.$metadata.httpStatusCode === 404);
const wait = () => ({ abortSignal: AbortSignal.timeout(20_000) });
const numberIn = (text: string | undefined): number | undefined =>
  text !== undefined && /^\d{1,12}$/.test(text.trim()) ? Number(text) : undefined;

/** The bucket with the notes. Each is sealed by whoever writes it. This only puts them there and finds them again. */
export class NoteShelf {
  readonly #s3: S3Client;
  readonly #bucket: string;
  constructor(options: { s3: S3Client; bucket: string }) {
    this.#s3 = options.s3;
    this.#bucket = options.bucket;
  }

  /** Never replaces one. */
  async put(name: string, body: Uint8Array): Promise<void> {
    await this.#put(NOTES + name, body, { IfNoneMatch: '*' });
  }
  /** Puts a copy back, unless it is there. */
  async putBack(name: string, body: Uint8Array): Promise<void> {
    await this.put(name, body).catch((error) => {
      if (!(error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412)) throw error;
    });
  }
  async get(name: string): Promise<Buffer | undefined> {
    return this.#get(NOTES + name);
  }
  /** Every note after this number, from the oldest to the newest. */
  async after(number: number): Promise<(NoteName & { name: string })[]> {
    const found: (NoteName & { name: string })[] = [];
    let next: string | undefined;
    do {
      const page = await this.#s3.send(
        new ListObjectsV2Command({
          Bucket: this.#bucket,
          Prefix: NOTES,
          // The names sort by their number, and a full stop comes before every digit
          StartAfter: `${NOTES}${digits(number + 1)}`,
          ...(next ? { ContinuationToken: next } : {}),
        }),
        wait(),
      );
      for (const { Key = '' } of page.Contents ?? []) {
        const name = Key.slice(NOTES.length);
        const read = readNoteName(name);
        if (read) found.push({ ...read, name });
      }
      next = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (next);
    return found.sort((a, b) => a.number - b.number);
  }
  /** Undefined when nothing was ever written here. */
  async last(): Promise<number | undefined> {
    return numberIn((await this.#get(LAST))?.toString('utf8'));
  }
  async setLast(number: number): Promise<void> {
    await this.#put(LAST, Buffer.from(String(number)));
  }
  async isMissing(): Promise<boolean> {
    return (await this.#get(MISSING)) !== undefined;
  }
  async setMissing(missing: boolean): Promise<void> {
    if (missing) await this.#put(MISSING, Buffer.from(''));
    else await this.#remove([MISSING]);
  }
  /** Those that no backup can need any more. */
  async remove(names: string[]): Promise<void> {
    for (let i = 0; i < names.length; i += 1000)
      await this.#remove(names.slice(i, i + 1000).map((name) => NOTES + name));
  }

  async #put(Key: string, Body: Uint8Array, more: { IfNoneMatch?: string } = {}): Promise<void> {
    await this.#s3.send(new PutObjectCommand({ Bucket: this.#bucket, Key, Body, ...more }), wait());
  }
  async #get(Key: string): Promise<Buffer | undefined> {
    try {
      const { Body } = await this.#s3.send(new GetObjectCommand({ Bucket: this.#bucket, Key }), wait());
      return Buffer.from((await Body?.transformToByteArray()) ?? []);
    } catch (error) {
      if (isNot(error)) return undefined;
      throw error;
    }
  }
  async #remove(keys: string[]): Promise<void> {
    const { Errors = [] } = await this.#s3.send(
      new DeleteObjectsCommand({ Bucket: this.#bucket, Delete: { Objects: keys.map((Key) => ({ Key })) } }),
      wait(),
    );
    if (Errors.length > 0) throw new Error(`Storage kept ${Errors.length} notes that should go`);
  }
}

const DAY = 86_400_000;
const none = (error: NodeJS.ErrnoException) => {
  // Anything else, such as a share that is gone, must not look like an empty folder
  if (error.code !== 'ENOENT') throw error;
};

/**
 * A second copy of the notes, in the folder of the backups. Unlike the copies of files this one is never of an earlier
 * moment: all of it counts, whichever day the rest goes back to. What the bucket has lost stays here.
 */
export class NoteCopies {
  readonly #shelf: NoteShelf;
  readonly #folder: string;
  constructor(options: { shelf: NoteShelf; folder: string }) {
    this.#shelf = options.shelf;
    this.#folder = options.folder;
  }

  /** Copies what is new. */
  async round(): Promise<void> {
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    const here = new Set(await this.#names(true));
    for (const { name } of await this.#shelf.after(0)) {
      if (here.has(name)) continue;
      const body = await this.#shelf.get(name);
      if (body) await this.#write(name, body);
    }
    const [there, mine] = [await this.#shelf.last(), await this.#last()];
    if (there !== undefined && there > (mine ?? -1)) await this.#write(LAST, Buffer.from(String(there)));
  }

  /** Forgets what was written before then, here and in the bucket: no backup that is left is from before it. */
  async expire(before: Date): Promise<void> {
    // A day more, because a note is written a moment before the database knows that it was
    const old = (one: NoteName | undefined) => one !== undefined && one.at.getTime() < before.getTime() - DAY;
    await this.#shelf.remove((await this.#shelf.after(0)).filter(old).map((one) => one.name));
    for (const name of await this.#names()) if (old(readNoteName(name))) await rm(join(this.#folder, name));
  }

  /**
   * Puts all of it into the bucket, beside what is there already, which can be newer. Gives every note that there is now,
   * or nothing when neither place has a list. The worker then waits until somebody has read what to do.
   */
  async back(): Promise<(NoteName & { name: string })[] | undefined> {
    for (const name of await this.#names()) {
      const body = await readFile(join(this.#folder, name));
      await this.#shelf.putBack(name, body);
    }
    const [there, mine] = [await this.#shelf.last(), await this.#last()];
    if (there === undefined && mine === undefined) {
      await this.#shelf.setMissing(true);
      return undefined;
    }
    if (mine !== undefined && mine > (there ?? -1)) await this.#shelf.setLast(mine);
    return this.#shelf.after(0);
  }

  async #last(): Promise<number | undefined> {
    return numberIn((await readFile(join(this.#folder, LAST), 'utf8').catch(none)) ?? undefined);
  }
  /** `tidy` also removes what was only half written when the program stopped. */
  async #names(tidy = false): Promise<string[]> {
    const all = (await readdir(this.#folder).catch(none)) ?? [];
    if (tidy) for (const name of all) if (name.endsWith('.part')) await rm(join(this.#folder, name));
    return all.filter((name) => readNoteName(name) !== undefined);
  }
  /** Only whoever makes the backups may open it, also in a folder that others can look into. */
  async #write(name: string, body: Uint8Array): Promise<void> {
    const place = join(this.#folder, name);
    await rm(`${place}.part`, { force: true });
    const file = await open(`${place}.part`, 'wx', 0o600);
    try {
      await file.writeFile(body);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(`${place}.part`, place);
  }
}
