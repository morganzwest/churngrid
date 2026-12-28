import { mkdir, readFile, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { Mirror } from '@churngrid/storage';
import type { Folder } from './folder.ts';
import { choose } from './plan.ts';
import { here, restore } from './restore.ts';

const HOUR = 3_600_000;
const gigabytes = (bytes: number) => Math.ceil(bytes / 1e9);
/** The name of a file of fingerprints says when they were made, and names sort by it. */
export const anchorOf = (at: Date) => `anchors/${at.toISOString()}.json`;
export const madeAt = (key: string) => new Date(key.replace(/^anchors\//, '').replace(/\.json$/, ''));

export interface Drilled extends Record<string, unknown> {
  at: Date;
  ok: boolean;
  /** What was wrong, in words for whoever runs the installation. */
  faults: string[];
}
/** Proves that the backups can be used, by building the database from them on the side and looking at it. */
export async function drill(o: { folder: Folder; anchors: Mirror; scratch: string }): Promise<Drilled> {
  const at = new Date();
  const to = join(o.scratch, 'drill');
  const faults: string[] = [];
  let seen: Record<string, unknown> = {};
  // Whoever comes second must not take the ground from under the first
  await mkdir(to, { mode: 0o700 }).catch((error) => {
    throw error.code === 'EEXIST' ? new Error('A drill is running already. Wait for it to finish.') : error;
  });
  try {
    const next = choose(await o.folder.points(), await o.folder.bases(), await o.folder.log());
    const { bavail, bsize } = await statfs(o.scratch);
    const [needed, free] = [next.point.bytes * 1.2 + 1e9, bavail * bsize];
    // The database that people work with may be on the same disk
    if (free < needed)
      throw new Error(
        `There is no room for a drill. It needs ${gigabytes(needed)} GB, and ${gigabytes(free)} GB are free.`,
      );
    const { point, base, stop } = await restore(o.folder, to, next.point.at);
    const restored = new Date();
    try {
      // The worker makes the fingerprints every hour
      const due = new Date(point.at.getTime() - 2 * HOUR);
      const [migrations, organisations, open, bytes, audited] = (
        await here(`select (select count(*) from churngrid.migrations), (select count(*) from churngrid.organisations),
          (select count(*) from churngrid.unprotected()), pg_database_size(current_database()),
          (select count(*) from churngrid.ledger_entries where at < '${due.toISOString()}')`)
      ).split('|');
      if (open !== '0')
        faults.push(
          `${open} tables have lost the rule that keeps organisations apart. Ask for help before you use this backup`,
        );
      // The newest fingerprints of the audit trails, which were kept apart from the database
      const newest = await o.anchors.newest(anchorOf(point.at));
      if (audited !== '0' && !(newest && madeAt(newest.key) >= due))
        faults.push('The fingerprints of the audit trails are missing, or the newest is more than two hours old');
      if (newest) {
        const { heads } = JSON.parse(await readFile(newest.path, 'utf8'));
        const changed = await here(
          `select count(*) from churngrid.ledger_compare('${JSON.stringify(heads).replaceAll("'", "''")}'::jsonb)`,
        );
        if (changed !== '0') faults.push(`${changed} audit trails are gone or do not match their fingerprints`);
      }
      seen = {
        to: point.at,
        lostSeconds: Math.round((at.getTime() - point.at.getTime()) / 1000),
        restoreSeconds: Math.round((restored.getTime() - at.getTime()) / 1000),
        copyFrom: base.at,
        megabytes: Math.round(Number(bytes) / 1024 / 1024),
        migrations: Number(migrations),
        organisations: Number(organisations),
        auditFingerprints: newest?.key ?? null,
      };
    } finally {
      await stop();
    }
  } catch (error) {
    faults.push((error as Error).message);
  } finally {
    await rm(to, { recursive: true, force: true });
  }
  const result = { at, ok: faults.length === 0, faults, ...seen };
  await o.folder.addDrill(result);
  return result;
}
