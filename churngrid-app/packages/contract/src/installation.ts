import { z } from 'zod';

const when = z.iso.datetime().nullable();
/** What the backups say about themselves after each round, for the page Installation (FR-177). */
export const BackupsTold = z.strictObject({
  /** The newest moment that can be gone back to, and the oldest. */
  last: when,
  from: when,
  /** The last time that the database was built from them on the side. */
  drill: z
    .strictObject({ at: z.iso.datetime(), ok: z.boolean(), faults: z.array(z.string().max(500)).max(3) })
    .nullable(),
  /** Bytes that are free in the folder of the backups, and on the disk with everything else. */
  free: z.strictObject({ backups: z.number(), machine: z.number() }).nullable(),
  /** Why the last round did not work. */
  problem: z.string().max(500).nullable(),
});
export type BackupsTold = z.infer<typeof BackupsTold>;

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
  /** `look` is for something that works but wants a person, or that is not ready yet. */
  state: 'works' | 'look' | 'fails';
  /** What is wrong, in words for whoever looks after the machine. */
  problem: string | null;
}
export interface InstallationPage {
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
