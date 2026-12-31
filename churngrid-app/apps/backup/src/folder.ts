import { createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { DamagedFile, decrypt, encrypt, HEADER, readHeader, stamp, stamped } from '@churngrid/storage';
import { type Base, expired, isSegment, type Line, type Log, linesOf, type Point } from './plan.ts';

const LAST = '.gz.enc';
const HISTORY = /^[0-9A-F]{8}\.history$/;
/** Also false for something that is no time at all. */
const isPast = (at: Date) => at.getTime() <= Date.now();
const none = (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
  return [];
};
class Unopened extends Error {}
/**
 * Where the backups are. The database is encrypted here with a key of its own, because the names in it are not. What
 * ChurnGrid keeps as files lies beside it in `files/` and `anchors/`, just as storage has it.
 *
 *   base/     the whole database, once a day
 *   wal/      the database's log, which leads from a copy to any point after it
 *   points/   the moments to go back to, a file for each day
 *   drills/   what each restore drill showed, with a proof that it was one
 *   database  whose backups these are
 *
 * Somebody else may be able to write here, on a share for instance. So whatever is read of the database is either proved
 * to be ours, or of a kind that can do no harm. The fingerprints in `anchors/` are not proved: they are in the clear. A name with a time that is still to come is nobody's: it would stop every later one.
 */
export class Folder {
  readonly path: string;
  readonly #key: Uint8Array;
  readonly #lines = new Map<number, Line[]>();
  constructor(path: string, key: string) {
    this.path = path;
    this.#key = Buffer.from(key, 'base64');
    // One that somebody typed, or 32 times the same byte, is no key
    if (this.#key.length !== 32 || new Set(this.#key).size < 16)
      throw new Error('CHURNGRID_BACKUP_KEY is missing or not valid');
  }
  /** `what` is part of the key, so that no file can stand in for another. */
  #keyOf(what: string, salt: Uint8Array): Uint8Array {
    return new Uint8Array(hkdfSync('sha256', this.#key, salt, `churngrid/backup/v1\0${what}`, 32));
  }
  /** Proves that a line of text was written with this key. */
  #proof(text: string): string {
    return createHmac('sha256', this.#keyOf('text', new Uint8Array())).update(text).digest('base64');
  }
  /** `name` is asked once everything is written, and whatever fails there leaves nothing behind either. */
  async #write(what: string, source: Readable, name = async () => what): Promise<void> {
    const part = join(this.path, `${what}.part`);
    await mkdir(dirname(part), { recursive: true });
    const salt = randomBytes(32);
    const file = { version: 1, salt, key: this.#keyOf(what, salt) };
    try {
      await pipeline(
        source,
        createGzip({ level: 3 }),
        (all: AsyncIterable<Uint8Array>) => encrypt(all, file),
        createWriteStream(part, { flush: true }),
      );
      await rename(part, join(this.path, (await name()) + LAST));
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
  }
  /** Gives the file to `into`, and fails if a single byte of it was changed. */
  async #read(what: string, into: NodeJS.WritableStream, name = what): Promise<void> {
    const path = join(this.path, name + LAST);
    const file = await open(path);
    const { buffer } = await file.read(Buffer.alloc(HEADER), 0, HEADER, 0).finally(() => file.close());
    try {
      const key = this.#keyOf(what, readHeader(buffer).salt);
      await pipeline(
        createReadStream(path, { start: HEADER }),
        (all: AsyncIterable<Uint8Array>) => decrypt(all, key),
        createGunzip(),
        into,
      );
    } catch (error) {
      if (!(error instanceof DamagedFile)) throw error;
      throw new Unopened(
        `${name + LAST} could not be opened. Either CHURNGRID_BACKUP_KEY is not the one it was made with, or the file is damaged.`,
      );
    }
  }
  async #names(folder: string): Promise<string[]> {
    const all = await readdir(join(this.path, folder)).catch(none);
    return all.filter((name) => name.endsWith(LAST)).map((name) => name.slice(0, -LAST.length));
  }

  /**
   * The log of two databases in one folder would be of no use for either. So the first one that comes here keeps it, and
   * goes on doing so after it was restored. Says whether it has only just come.
   */
  async claim(database: string): Promise<boolean> {
    const [path, proof] = [join(this.path, 'database'), this.#proof(`database ${database}`)];
    const there = await readFile(path, 'utf8').catch(none);
    if (there.length === 0) {
      await writeFile(path, proof, { flush: true });
      return true;
    }
    if (there !== proof)
      throw new Error(
        'The folder holds the backups of another installation, or they were made with another CHURNGRID_BACKUP_KEY. Nothing was written. To go back to them, restore first. Otherwise choose an empty folder.',
      );
    return false;
  }

  /** Its name says when it was finished, because only what comes after that can be reached from it. `end` waits for that. */
  async addBase(source: Readable, segment: string, end: () => Promise<string>): Promise<void> {
    await this.#write(`base/${segment}`, source, async () => {
      const last = await end();
      return this.#base({ at: new Date(), segment, end: last });
    });
  }
  #base({ at, segment, end }: Base): string {
    return `base/${stamp(at)}_${segment}_${end}`;
  }
  readBase(base: Base, into: NodeJS.WritableStream): Promise<void> {
    return this.#read(`base/${base.segment}`, into, this.#base(base));
  }
  async bases(): Promise<Base[]> {
    return (await this.#names('base')).flatMap((name) => {
      const [at = '', segment = '', end = ''] = name.split('_');
      const base = { at: stamped(at), segment, end };
      return isPast(base.at) && isSegment(segment) && isSegment(end) ? [base] : [];
    });
  }

  addLog(name: string, source: Readable): Promise<void> {
    return this.#write(`wal/${name}`, source);
  }
  readLog(name: string, into: NodeJS.WritableStream): Promise<void> {
    return this.#read(`wal/${name}`, into);
  }
  /** The parts of the log, and the short files that say where a restored database went on in a new line. */
  logs(): Promise<string[]> {
    return this.#names('wal');
  }
  async log(): Promise<Log> {
    const names = await this.logs();
    for (const name of names) {
      const line = Number.parseInt(name, 16);
      if (!HISTORY.test(name) || this.#lines.has(line)) continue;
      const parts: Buffer[] = [];
      const into = new Writable({ write: (part, _, next) => next(void parts.push(part)) });
      try {
        await this.readLog(name, into);
      } catch (error) {
        // Only what came before that line cannot be reached then, and the rest still can
        if (error instanceof Unopened) continue;
        throw error;
      }
      this.#lines.set(line, linesOf(Buffer.concat(parts).toString()));
    }
    return { segments: new Set(names.filter(isSegment)), lines: this.#lines };
  }

  #pointProof({ at, segment, bytes }: Point): string {
    return this.#proof(`point ${at.toISOString()} ${segment} ${bytes}`);
  }
  async addPoint(point: Point): Promise<void> {
    await mkdir(join(this.path, 'points'), { recursive: true });
    const file = join(this.path, 'points', `${point.at.toISOString().slice(0, 10)}.jsonl`);
    // On a line of its own, whatever became of the one before
    await appendFile(file, `\n${JSON.stringify({ ...point, proof: this.#pointProof(point) })}`, { flush: true });
  }
  /** Some storage adds folders of its own to every folder. */
  async #list(folder: string, ending: string): Promise<string[]> {
    const names = await readdir(join(this.path, folder)).catch(none);
    return names.filter((name) => name.endsWith(ending));
  }
  async points(): Promise<Point[]> {
    const days = await this.#list('points', '.jsonl');
    const texts = await Promise.all(days.map((day) => readFile(join(this.path, 'points', day), 'utf8')));
    let others = 0;
    const ours = texts
      .flatMap((text) => text.split('\n'))
      .flatMap((line) => {
        try {
          const { at, segment, bytes, proof } = JSON.parse(line);
          const point = { at: new Date(at), segment, bytes };
          if (this.#pointProof(point) === proof) return [point];
          others++;
        } catch {
          // An empty line, or one that was being written when the computer stopped
        }
        return [];
      });
    if (others && !ours.length)
      throw new Error(
        'None of the moments in points/ was written with this CHURNGRID_BACKUP_KEY. Check that infra/.env is the one that these backups were made with.',
      );
    return ours.filter((point) => isPast(point.at));
  }

  async addDrill(result: { at: Date; ok: boolean; faults: string[] } & Record<string, unknown>): Promise<void> {
    await mkdir(join(this.path, 'drills'), { recursive: true });
    const proof = this.#proof(`drill ${JSON.stringify(result)}`);
    await writeFile(
      join(this.path, 'drills', `${stamp(result.at)}.json`),
      `${JSON.stringify({ ...result, proof }, undefined, 2)}\n`,
      { flush: true },
    );
  }
  /** What anybody else wrote there counts for nothing, and neither does one that was only half written. */
  async lastDrill(): Promise<{ at: Date; ok: boolean; faults: string[] } | undefined> {
    for (const name of (await this.#list('drills', '.json')).sort().reverse()) {
      const text = await readFile(join(this.path, 'drills', name), 'utf8');
      try {
        const { proof, ...result } = JSON.parse(text);
        const at = new Date(result.at);
        if (proof === this.#proof(`drill ${JSON.stringify(result)}`) && isPast(at))
          return { at, ok: result.ok, faults: result.faults };
      } catch {
        // No JSON
      }
    }
    return undefined;
  }

  /** What was only half written when the program stopped. */
  async tidy(): Promise<void> {
    for (const folder of ['base', 'wal'])
      for (const name of await readdir(join(this.path, folder)).catch(none))
        if (name.endsWith('.part')) await rm(join(this.path, folder, name));
  }
  /** Removes what is older than backups are kept, and says before when. */
  async expire(days: number, now = new Date()): Promise<Date> {
    const logs = (await this.logs()).filter(isSegment);
    const { before, bases, segments } = expired(await this.bases(), logs, days, now);
    for (const base of bases) await rm(join(this.path, this.#base(base) + LAST));
    for (const segment of segments) await rm(join(this.path, 'wal', segment + LAST));
    const day = before.toISOString().slice(0, 10);
    for (const name of await readdir(join(this.path, 'points')).catch(none))
      if (name.slice(0, 10) < day) await rm(join(this.path, 'points', name));
    return before;
  }
}
