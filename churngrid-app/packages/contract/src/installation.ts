import { z } from 'zod';

const when = z.iso.datetime().nullable();
/** What the backups say about themselves after each round, for the page Installation (FR-177). */
export const BackupsTold = z.strictObject({
  /** The newest moment that can be gone back to, and the oldest. */
  last: when,
  from: when,
  /** The last time that the database was built from them on the side. */
  drill: z
    .strictObject({ at: z.iso.datetime(), ok: z.boolean(), faults: z.array(z.string().max(300)).max(3) })
    .nullable(),
  /** Bytes that are free in the folder of the backups, and on the disk with everything else. */
  free: z.strictObject({ backups: z.number().nullable(), machine: z.number().nullable() }),
  /** Why the last round did not work. Never in the words of a program: those can hold the ID of an organisation. */
  problem: z.enum(['full', 'away', 'refused', 'other']).nullable(),
});
export type BackupsTold = z.infer<typeof BackupsTold>;

/** What the worker says about itself. */
export const WorkerTold = z.strictObject({
  /**
   * Why it does nothing yet. After a restore it first compares the database with what had happened since (issue 3). For
   * that it needs the whole list, and has to be able to open it.
   */
  held: z.enum(['comparing', 'missing', 'unreadable', 'away']).nullable(),
});
export type WorkerTold = z.infer<typeof WorkerTold>;

/** Something that a restore has brought back, and that an Owner has to decide about. Nobody gets in with it meanwhile. */
export interface CameBackItem {
  kind: 'member' | 'key' | 'token' | 'erasure' | 'notes';
  id: string;
  /** What had been done about it before the restore. */
  what: 'removed' | 'suspended' | 'revoked' | 'replaced' | 'no-question' | 'lost';
  name: string;
  /** An email address, or the first characters of a key. */
  more: string | null;
  workspace: string | null;
  /** It could not be shut out, because an organisation keeps its last Owner. */
  open: boolean;
  /** Who has to be erased by hand, because the question was made after the backup. */
  erase: { record: string; same: string[]; table: string | null; column: string | null } | null;
}

/** Every part of an installation, by the name that Compose has for it. */
export const PARTS = {
  postgres: { name: 'Database', does: 'Accounts, settings, scores and the audit trail' },
  storage: { name: 'File storage', does: 'Copies, trained versions and reports, all encrypted' },
  worker: { name: 'Worker', does: 'Syncs, scoring runs, reports, email and webhooks' },
  engine: { name: 'Engine', does: 'Prepares data, trains and scores' },
  reader: { name: 'Reader', does: 'Reads files and connected sources' },
  guard: { name: 'Outbound guard', does: 'The only way out: to sources, mail servers and webhooks' },
  backup: { name: 'Backups', does: 'Copies the database and every file, every two minutes' },
} as const;
export type PartName = keyof typeof PARTS;
export interface Part {
  name: PartName;
  /** `starts` is for what is not ready yet and needs nobody, and `look` for what works but wants a person. */
  state: 'works' | 'starts' | 'look' | 'fails';
  /** What is wrong, in words for whoever looks after the machine. */
  problem: string | null;
}
export interface InstallationPage {
  /** When it was looked at. */
  at: string;
  parts: Part[];
  /** Whether there is a mail server in the settings. */
  mail: boolean;
  /** Null when it was built without `./churngrid`, which is what writes the release down. */
  release: string | null;
  since: string | null;
  backups: BackupsTold | null;
}
/** A release is a tag. Anything else is a commit between two of them. */
export const isRelease = (name: string) => /^v\d+\.\d+\.\d+$/.test(name);
