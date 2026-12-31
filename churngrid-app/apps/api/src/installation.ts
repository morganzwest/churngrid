import { BackupsTold, Fault, type InstallationPage, PARTS, type Part, type PartName } from '@churngrid/contract';
import { type Db, schema, sql, type Tenant } from '@churngrid/db';
import { nothing, type Route, route } from './route.ts';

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
const minutes = (from: Date, now: number) => {
  const n = Math.max(1, Math.round((now - from.getTime()) / MINUTE));
  if (n >= 48 * 60) return `${Math.round(n / 60 / 24)} days`;
  if (n >= 120) return `${Math.round(n / 60)} hours`;
  return `${n} minute${n === 1 ? '' : 's'}`;
};
const stretch = (ms: number) => minutes(new Date(0), ms);

/** What to say about each part. Only decisions, so that each can be tested by itself. */
export function judge(found: Found, now = Date.now()): InstallationPage {
  const { release, programs, answers } = found;
  const heard = (name: string) => programs?.find((p) => p.name === name);
  const told = BackupsTold.safeParse(heard('backup')?.told).data ?? null;
  const works = { state: 'works', problem: null } as const;
  const fails = (problem: string) => ({ state: 'fails', problem }) as const;
  const look = (problem: string) => ({ state: 'look', problem }) as const;
  const older = (p: Heard) =>
    p.release === release ? undefined : fails(`It still runs ${p.release || 'another release'}. Start it again.`);

  const worker = () => {
    const it = heard('worker');
    if (!it) return fails('It has not started yet.');
    if (now - it.at.getTime() > QUIET) return fails(`It has not said anything for ${minutes(it.at, now)}.`);
    return older(it) ?? works;
  };
  const backup = () => {
    const it = heard('backup');
    if (!it || !told) return look('They have not begun yet.');
    if (!told.last)
      return told.problem || now - it.since.getTime() > FIRST
        ? fails(`There is no backup yet. ${told.problem ?? 'The first one takes too long.'}`)
        : look('The first one is being made. That takes a few minutes, and longer with a large database.');
    const age = now - Date.parse(told.last);
    if (age > LATE)
      return fails(
        `The last one is from ${stretch(age)} ago. ${told.problem ?? 'The folder of the backups may be full or not connected.'}`,
      );
    if (told.drill && !told.drill.ok)
      return fails(`The last test showed that they cannot be used. ${told.drill.faults.join(' ')}`.trim());
    const short = told.free && Math.min(told.free.backups, told.free.machine);
    return (
      older(it) ??
      (short !== null && short < LITTLE ? look('There is little room left. See below where, and make some.') : works)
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
  return {
    parts: (Object.keys(PARTS) as PartName[]).map((name) => ({ name, ...states[name] })),
    mail: found.mail,
    release: release || null,
    since: heard('worker')?.release === release ? (heard('worker')?.since.toISOString() ?? null) : null,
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
    const mark = { works: 'ok     ', look: 'look   ', fails: 'FAILED ' };
    return {
      lines: parts.map((p) => `  ${mark[p.state]} ${PARTS[p.name].name}${p.problem ? `: ${p.problem}` : ''}`),
      well: parts.every((p) => p.state !== 'fails'),
    };
  }
}

export const installation: Record<string, Route<unknown>> = {
  'GET /installation': route('installation', nothing, ({ installation }, { tenant }) => installation.page(tenant)),
};
