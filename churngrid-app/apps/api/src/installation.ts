import {
  BackupsTold,
  Fault,
  type InstallationPage,
  PARTS,
  type Part,
  type PartName,
  WorkerTold,
} from '@churngrid/contract';
import { type Db, schema, sql, type Tenant } from '@churngrid/db';

const MINUTE = 60_000;
/** The worker says that it is alive every quarter of a minute. */
const QUIET = 2 * MINUTE;
/** NFR-8: at most five minutes are lost. */
const LATE = 5 * MINUTE;
/** The first full copy of a database that is not empty takes a while. */
const FIRST = 60 * MINUTE;
const LITTLE = 5e9;

interface Heard {
  name: string;
  release: string;
  since: Date;
  at: Date;
  told: unknown;
}
/** What was found out about each part. */
export interface Found {
  release: string;
  mail: boolean;
  /** Empty when the database does not answer. */
  programs: Heard[] | undefined;
  answers: Record<'storage' | 'engine' | 'reader' | 'guard', boolean>;
}
const stretch = (ms: number) => {
  const n = Math.max(1, Math.round(ms / MINUTE));
  if (n >= 48 * 60) return `${Math.round(n / 60 / 24)} days`;
  if (n >= 120) return `${Math.round(n / 60)} hours`;
  return `${n} minute${n === 1 ? '' : 's'}`;
};

const WHY = {
  full: 'The folder of the backups is full. Make some room there.',
  away: 'The folder of the backups cannot be reached. Its disk or share may not be connected.',
  refused: 'The backups may not write to their folder. It has to belong to user 70.',
  other: 'The folder of the backups may be full or not connected.',
};
const READ = 'Nothing runs until somebody has read “After a restore” in docs/RUNNING.md.';
const HELD = {
  missing: `The list of who was erased, removed or shut out since the backup is not there, or not all of it. ${READ}`,
  unreadable: `The list of who was erased, removed or shut out since the backup cannot be opened. ${READ}`,
  away: 'It cannot compare the database with what has happened since the last backup, because something that it needs does not answer. It tries again every half minute.',
};
const gigabytes = (bytes: number) => `${Math.floor(bytes / 1e9)} GB`;

/** What to say about each part. Only decisions, so that each can be tested by itself. */
export function judge(found: Found, now = Date.now()): InstallationPage {
  const { release, programs, answers } = found;
  const heard = (name: string) => programs?.find((p) => p.name === name);
  const told = BackupsTold.safeParse(heard('backup')?.told).data ?? null;
  const works = { state: 'works', problem: null } as const;
  const says = (state: 'starts' | 'look' | 'fails') => (problem: string) => ({ state, problem }) as const;
  const [starts, look, fails] = [says('starts'), says('look'), says('fails')];
  const since = (at: Date) => stretch(now - at.getTime());
  const older = (p: Heard) =>
    p.release === release
      ? undefined
      : fails(`It still runs ${p.release || 'another release'}. ./churngrid install starts the right one.`);

  const worker = () => {
    const it = heard('worker');
    if (!it) return fails('It has not started yet.');
    if (now - it.at.getTime() > QUIET) return fails(`It has not said anything for ${since(it.at)}.`);
    const held = WorkerTold.safeParse(it.told).data?.held;
    if (held === 'comparing')
      return starts('It compares the database with what had happened since the backup. Nothing else runs until then.');
    return older(it) ?? (held ? fails(HELD[held]) : works);
  };
  const first = 'The first backup is being made. It takes a few minutes, and longer with a large database.';
  const backup = () => {
    const it = heard('backup');
    // It speaks after its first round, so the worker says for how long there has been nothing
    const from = (it ?? heard('worker'))?.since.getTime() ?? now;
    const waits = now - from > FIRST;
    if (!it || !told) return waits ? fails('They have not begun.') : starts(first);
    const quiet =
      now - it.at.getTime() > LATE && `The program that makes them has not said anything for ${since(it.at)}.`;
    const why = quiet || WHY[told.problem ?? 'other'];
    if (!told.last) {
      if (quiet || told.problem) return fails(`There is no backup yet. ${why}`);
      return waits ? fails('There is no backup yet. The first one takes too long.') : starts(first);
    }
    const age = now - Date.parse(told.last);
    if (age < -MINUTE)
      return fails('The last one is from a time that is still to come. The clock of the machine is wrong.');
    if (age > LATE) return fails(`The last one is from ${stretch(age)} ago. ${why}`);
    if (told.drill && !told.drill.ok)
      return fails(`The last test showed that they cannot be used. ${told.drill.faults.join(' ')}`.trim());
    const short = (free: number | null, where: string) =>
      free !== null && free < LITTLE ? look(`Only ${gigabytes(free)} are free ${where}. Make some room.`) : undefined;
    return (
      older(it) ??
      short(told.free.backups, 'in the folder of the backups') ??
      short(told.free.machine, 'on the machine') ??
      works
    );
  };
  const answer = (name: keyof Found['answers']) => (answers[name] ? works : fails('It does not answer.'));
  const unknown = fails('Nothing is known about it while the database does not answer.');
  const states: Record<PartName, Omit<Part, 'name'>> = {
    postgres: programs ? works : fails('It does not answer.'),
    storage: answer('storage'),
    worker: programs ? worker() : unknown,
    engine: answer('engine'),
    reader: answer('reader'),
    guard: answer('guard'),
    backup: programs ? backup() : unknown,
  };
  const running = heard('worker');
  return {
    at: new Date(now).toISOString(),
    parts: (Object.keys(PARTS) as PartName[]).map((name) => ({ name, ...states[name] })),
    mail: found.mail,
    release: release || null,
    since: running?.release === release ? running.since.toISOString() : null,
    backups: told,
  };
}

export interface InstallationOptions {
  db: Db;
  release: string;
  mail: boolean;
  /** Whether each one answers. */
  ask: Record<keyof Found['answers'], () => Promise<boolean>>;
}
/** How the installation is doing (FR-177). */
export class Installation {
  readonly #o: InstallationOptions;
  constructor(options: InstallationOptions) {
    this.#o = options;
  }

  async look(): Promise<InstallationPage> {
    const { db, ask, release, mail } = this.#o;
    const [programs, storage, engine, reader, guard] = await Promise.all([
      db.withoutTenant((tx) => tx.select().from(schema.programs)).catch(() => undefined),
      ask.storage(),
      ask.engine(),
      ask.reader(),
      ask.guard(),
    ]);
    return judge({ release, mail, programs, answers: { storage, engine, reader, guard } });
  }

  /** The same for a person. Somebody else's organisation learns no more than that there is nothing here. */
  async page(tenant: Tenant): Promise<InstallationPage> {
    const [row] = await this.#o.db.withTenant(tenant, (tx) =>
      tx.execute<{ runs: boolean }>(sql`select churngrid.runs_installation() as runs`),
    );
    if (!row?.runs) throw new Fault('not-found', 'There is nothing at this address.');
    return this.look();
  }

  /** For `./churngrid`: a line for each part, and whether all of them work. */
  async check(): Promise<{ lines: string[]; well: boolean }> {
    const { parts } = await this.look();
    const mark = { works: 'ok      ', starts: 'starts  ', look: 'look    ', fails: 'FAILED  ' };
    const lines = parts.map(({ name, state, problem }) => {
      const more = state === 'fails' ? ` ./churngrid logs ${name} says more.` : '';
      // A program that somebody has taken over must not send codes to a terminal
      return `  ${mark[state]} ${PARTS[name].name}${problem ? `: ${problem}${more}` : ''}`.replace(/\p{Cc}/gu, ' ');
    });
    return { lines, well: parts.every((p) => p.state !== 'fails') };
  }
}
