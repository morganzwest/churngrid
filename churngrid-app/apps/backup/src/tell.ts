import { readFile, statfs } from 'node:fs/promises';
import { BackupsTold } from '@churngrid/contract';
import type { Folder } from './folder.ts';
import { ask } from './tools.ts';

const free = (path: string) => statfs(path).then(({ bavail, bsize }) => bavail * bsize);
const KINDS: Record<string, BackupsTold['problem']> = {
  ENOSPC: 'full',
  EDQUOT: 'full',
  EACCES: 'refused',
  EPERM: 'refused',
  EROFS: 'refused',
  ENOENT: 'away',
  EIO: 'away',
  ESTALE: 'away',
  ENOTCONN: 'away',
  EHOSTDOWN: 'away',
};
/** Only what kind of fault it was. The log has the words, which can hold paths with the ID of an organisation. */
export const kindOf = (error: unknown): BackupsTold['problem'] =>
  KINDS[(error as NodeJS.ErrnoException).code ?? ''] ?? 'other';

/** What there is to say about the backups after a round, whether or not it worked. */
export async function telling(o: {
  folder: Pick<Folder, 'path' | 'bases' | 'lastDrill'>;
  scratch: string;
  /** Holds the last moment that something led to, also after a restart. */
  health: string;
  problem: BackupsTold['problem'];
}): Promise<BackupsTold> {
  // The folder may be what is wrong
  const unless = <T>(work: Promise<T>) => work.catch(() => null);
  const [last, bases, drill, backups, machine] = await Promise.all([
    unless(readFile(o.health, 'utf8')),
    unless(o.folder.bases()),
    unless(o.folder.lastDrill()),
    unless(free(o.folder.path)),
    unless(free(o.scratch)),
  ]);
  const first = Math.min(...(bases ?? []).map((base) => base.at.getTime()));
  return BackupsTold.parse({
    last,
    from: last && Number.isFinite(first) ? new Date(first).toISOString() : null,
    drill: drill
      ? {
          at: drill.at.toISOString(),
          ok: drill.ok,
          faults: drill.faults.slice(0, 3).map((f) => f.replace(/\p{Cc}+/gu, ' ').slice(0, 300)),
        }
      : null,
    free: { backups, machine },
    problem: o.problem,
  });
}
const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;
export const inWords = (told: BackupsTold, release: string) =>
  `select churngrid.program_told(${quoted(release)}, ${quoted(JSON.stringify(told))}::jsonb)`;

/** Says it to the database, where the API finds it. It is the one thing that the backups can write there. */
export async function tell(o: Parameters<typeof telling>[0]): Promise<void> {
  await ask(inWords(await telling(o), process.env.CHURNGRID_RELEASE ?? ''));
}
