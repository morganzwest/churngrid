import { createReadStream } from 'node:fs';
import { access, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Mirror, NoteCopies } from '@churngrid/storage';
import type { Folder } from './folder.ts';
import { from, isSegment, nameOf } from './plan.ts';
import { ask, streamed, tool } from './tools.ts';

const SLOT = 'churngrid_backup';
const HOUR = 3_600_000;

export interface KeepOptions {
  folder: Folder;
  mirrors: Mirror[];
  /** What a restore may not undo. All of it counts, whichever moment the rest goes back to. */
  notes: NoteCopies;
  /** Where the log arrives before it is encrypted. On a disk of this computer. */
  scratch: string;
  days: number;
  log: (entry: { event: string } & Record<string, unknown>) => void;
}
/** Copies the database and the files, over and over. */
export class Keeper {
  readonly #o: KeepOptions;
  #basing = false;
  #begun = false;
  constructor(options: KeepOptions) {
    this.#o = options;
  }

  /** The database keeps its log for us until we have it. If that grew too large it let go, and we begin again. */
  async #slot(): Promise<void> {
    const status = await ask(`select wal_status from pg_replication_slots where slot_name = '${SLOT}'`);
    if (status && status !== 'lost') return;
    if (status) await ask(`select pg_drop_replication_slot('${SLOT}')`);
    await rm(this.#wal, { recursive: true, force: true });
    await ask(`select pg_create_physical_replication_slot('${SLOT}', true)`);
  }
  get #wal() {
    return join(this.#o.scratch, 'wal');
  }

  /** Puts into the folder what has arrived of the log. */
  async #store(): Promise<void> {
    const { folder } = this.#o;
    const kept = new Set(await folder.logs());
    const all = (await readdir(this.#wal)).sort();
    for (const name of all) {
      if (!isSegment(name) && !name.endsWith('.history')) continue;
      if (!kept.has(name)) await folder.addLog(name, createReadStream(join(this.#wal, name)));
      // The newest stays, because the program looks at it to know where to go on
      if (isSegment(name) && name !== all.findLast(isSegment)) await rm(join(this.#wal, name));
    }
  }
  /** Fetches the log up to the end of this part. */
  async #fetch(segment: string): Promise<void> {
    await mkdir(this.#wal, { recursive: true });
    // What the folder could not take the last time comes first. Until it can, the database keeps the rest, up to a limit,
    // and this disk does not fill up
    await this.#store();
    const [high, low] = [segment.slice(8, 16), Number.parseInt(segment.slice(16), 16)];
    const end = `${high}/${low.toString(16).padStart(2, '0')}FFFFFF`;
    await tool('pg_receivewal', ['-D', this.#wal, '-S', SLOT, '--endpos', end, '--no-loop'], AbortSignal.timeout(HOUR));
    await this.#store();
  }

  async #base(): Promise<void> {
    const { folder, mirrors, log } = this.#o;
    // Somebody may have emptied the folder or put another in its place
    for (const mirror of mirrors) mirror.lookAgain();
    const now = () => ask('select pg_walfile_name(pg_current_wal_lsn())');
    // Taken before it begins, so it is never later than what the copy needs
    const segment = await now();
    await streamed(
      'pg_basebackup',
      ['-D', '-', '-F', 'tar', '-X', 'none', '-c', 'fast', '--no-password'],
      ({ out, ended }) => folder.addBase(Readable.from(out), segment, () => ended.then(now)),
    );
    log({ event: 'backup-base-made', segment });
  }
  /**
   * Once a day, and at once when nothing leads to the newest point. Beside the rounds, because a large database takes
   * long. Gives back whether something does.
   */
  async #baseDue(at: Date, segment: string): Promise<boolean> {
    const bases = await this.#o.folder.bases();
    const leads = from({ at, segment }, bases, await this.#o.folder.log()) !== undefined;
    const newest = Math.max(0, ...bases.map((b) => b.at.getTime()));
    // One that was finished during this round leads to the next
    if (this.#basing || at.getTime() - newest < (leads ? 24 * HOUR : 0)) return leads;
    if (!leads && bases.length) this.#o.log({ event: 'backup-log-incomplete' });
    this.#basing = true;
    void this.#base()
      .catch((error) => this.#o.log({ event: 'backup-base-failed', error: (error as Error).message }))
      .finally(() => {
        this.#basing = false;
      });
    return leads;
  }

  /** Makes sure that the folder is ours, and makes room in it. */
  async #begin(): Promise<void> {
    const { folder, mirrors, notes, scratch, days, log } = this.#o;
    const claimed = join(scratch, 'claimed');
    if (await folder.claim(await ask('select system_identifier from pg_control_system()'))) {
      const before = await access(claimed).then(
        () => true,
        () => false,
      );
      if (before) log({ event: 'backup-folder-empty' });
    }
    await writeFile(claimed, '');
    if (!this.#begun) await folder.tidy();
    this.#begun = true;
    // Each time and before anything else, or a full disk would never have room again
    const before = await folder.expire(days);
    for (const mirror of mirrors) await mirror.expire(before);
    await notes.expire(before);
  }

  /** Makes one more moment to go back to. `leads` is false while the first copy of the database is still being made. */
  async round(): Promise<{ at: Date; leads: boolean }> {
    const { folder, mirrors, notes, log } = this.#o;
    await this.#begin();
    const at = new Date();
    await this.#slot();
    // First the mark in the database, then the files, so that every file that the database knew of then is among them
    // unless it was deleted since
    const segment = await ask(`select pg_walfile_name(pg_create_restore_point('${nameOf(at)}'))`);
    await ask('select pg_switch_wal()');
    const bytes = Number(await ask('select pg_database_size(current_database())'));
    // All to their ends, even if one fails, or the next round would write to the same files beside this one
    const done = await Promise.allSettled([
      this.#fetch(segment),
      notes.round(),
      ...mirrors.map((mirror) => mirror.round(at)),
    ]);
    for (const one of done) if (one.status === 'rejected') throw one.reason;
    for (const one of done) {
      if (one.status === 'rejected' || !one.value) continue;
      const { refused, removed, kept } = one.value;
      if (refused) log({ event: 'backup-names-refused', files: refused });
      if (removed > 10 && removed > kept) log({ event: 'backup-files-gone', files: removed });
    }
    await folder.addPoint({ at, segment, bytes });
    return { at, leads: await this.#baseDue(at, segment) };
  }
}
