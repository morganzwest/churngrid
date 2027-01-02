/**
 * Keeps the backups, and puts one back. docs/RUNNING.md says how each is used.
 *
 *   (nothing)               copies the database and the files every two minutes, and tries the copies once a month
 *   drill                   tries them now
 *   points                  lists the days that can be gone back to
 *   restore [moment]        fills an empty installation with the newest backup, or the newest before that moment
 *   health                  whether the newest backup is recent enough, for Compose
 *   log <name> <path>       gives a part of the database's log to PostgreSQL while it restores
 */
import { createWriteStream, existsSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { connectStorage, Mirror, NoteCopies, NoteShelf, prepareBuckets } from '@churngrid/storage';
import { z } from 'zod';
import { anchorOf, drill, madeAt } from './drill.ts';
import { Folder } from './folder.ts';
import { Keeper } from './keep.ts';
import { since } from './notes.ts';
import { choose, from } from './plan.ts';
import { here, restore } from './restore.ts';
import { kindOf, tell } from './tell.ts';

const EVERY = 120_000;
/** NFR-8: at most five minutes are lost. */
const LATE = 300_000;
const DAY = 86_400_000;
const DATABASE = '/var/lib/postgresql/18/docker';
const SCRATCH = '/scratch';
const HEALTH = join(SCRATCH, 'last');

const say = (entry: object) => process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
const [task = 'keep', ...given] = process.argv.slice(2);
const folder = new Folder('/backup', process.env.CHURNGRID_BACKUP_KEY ?? '');

/** Read only by what needs it: PostgreSQL runs `log` without any of these. */
function parts() {
  const read = z
    .object({
      CHURNGRID_BACKUP_DAYS: z.coerce.number().int().min(1).max(3650).default(35),
      CHURNGRID_S3_ENDPOINT: z.url(),
      CHURNGRID_S3_REGION: z.string().default('local'),
      CHURNGRID_S3_KEY_ID: z.string().min(1),
      CHURNGRID_S3_SECRET: z.string().min(1),
      CHURNGRID_S3_FILES: z.string().default('churngrid-files'),
      CHURNGRID_S3_ANCHORS: z.string().default('churngrid-anchors'),
      CHURNGRID_S3_NOTES: z.string().default('churngrid-notes'),
      CHURNGRID_ANCHOR_DAYS: z.coerce.number().int().min(1).max(3650).default(400),
    })
    // An empty value means the same as none, because Compose cannot leave one out
    .safeParse(Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== '')));
  if (!read.success) {
    const names = read.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Missing or not valid in infra/.env: ${names}. docs/RUNNING.md says what each one is.`);
  }
  const s = read.data;
  const s3 = connectStorage({
    endpoint: s.CHURNGRID_S3_ENDPOINT,
    region: s.CHURNGRID_S3_REGION,
    keyId: s.CHURNGRID_S3_KEY_ID,
    secret: s.CHURNGRID_S3_SECRET,
  });
  const files = new Mirror({ s3, bucket: s.CHURNGRID_S3_FILES, folder: join(folder.path, 'files') });
  const anchors = new Mirror({
    s3,
    bucket: s.CHURNGRID_S3_ANCHORS,
    folder: join(folder.path, 'anchors'),
    locked: true,
  });
  const notes = new NoteCopies({
    shelf: new NoteShelf({ s3, bucket: s.CHURNGRID_S3_NOTES }),
    folder: join(folder.path, 'notes'),
  });
  return { s, s3, files, anchors, notes };
}

async function keep() {
  const { s, files, anchors, notes } = parts();
  await rm(join(SCRATCH, 'drill'), { recursive: true, force: true });
  const keeper = new Keeper({
    folder,
    mirrors: [files, anchors],
    notes,
    scratch: SCRATCH,
    days: s.CHURNGRID_BACKUP_DAYS,
    log: say,
  });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => process.exit(0));
  let drilling = false;
  for (;;) {
    const started = Date.now();
    let problem: ReturnType<typeof kindOf> = null;
    try {
      const { at, leads } = await keeper.round();
      // Not healthy before something leads there: a mark alone is no backup
      if (leads) await writeFile(HEALTH, at.toISOString());
      const last = await folder.lastDrill();
      // Once a month, or every day until one passes
      if (!drilling && leads && (!last || started - last.at.getTime() > (last.ok ? 30 : 1) * DAY)) {
        drilling = true;
        // Beside the rounds, so that the copies go on meanwhile
        void drill({ folder, anchors, scratch: SCRATCH })
          .then((result) => say({ event: result.ok ? 'backup-drill-passed' : 'backup-drill-failed', ...result }))
          .catch((error) => say({ event: 'backup-drill-failed', faults: [(error as Error).message] }))
          .finally(() => {
            drilling = false;
          });
      }
    } catch (error) {
      problem = kindOf(error);
      say({ event: 'backup-failed', error: (error as Error).message });
    }
    // For the page Installation. Whatever happens to that must not stop a backup
    await tell({ folder, scratch: SCRATCH, health: HEALTH, problem }).catch((error) =>
      say({ event: 'backup-not-told', error: (error as Error).message }),
    );
    await new Promise((next) => setTimeout(next, Math.max(1000, started + EVERY - Date.now())));
  }
}

async function putBack(until: Date | undefined) {
  if (existsSync(join(DATABASE, 'PG_VERSION')))
    throw new Error('There is a database here already. Nothing was changed. See “Restore” in docs/RUNNING.md.');
  const { s, s3, files, anchors, notes } = parts();
  const { point } = choose(await folder.points(), await folder.bases(), await folder.log(), until);
  process.stdout.write(`Going back to ${point.at.toISOString()}\n`);
  await prepareBuckets(s3, {
    files: s.CHURNGRID_S3_FILES,
    anchors: s.CHURNGRID_S3_ANCHORS,
    notes: s.CHURNGRID_S3_NOTES,
  });
  // The files first. If something fails after them, the same command can simply be given again
  const copied = await files.back(point.at);
  await anchors.back(point.at, {
    // Later ones are of a database that no longer counts, and would look as if somebody had changed this one
    last: anchorOf(point.at),
    lock: (key) => new Date(Math.max(Date.now() + DAY, (madeAt(key).getTime() || 0) + s.CHURNGRID_ANCHOR_DAYS * DAY)),
  });
  process.stdout.write(`${copied} files are back\n`);
  // All of them, and not only those of that moment: they say what has happened since
  const all = await notes.back();
  // Beside where it belongs, so that one that is only half there is never taken for a database
  const beside = join(dirname(DATABASE), 'restoring');
  await rm(beside, { recursive: true, force: true });
  const { stop } = await restore(folder, beside, point.at);
  // Whoever was signed in then may have been shut out since
  await here('delete from churngrid.sessions; delete from churngrid.trusted_devices');
  // What the programs said about themselves then. A backup from before they did has no such table
  await here(
    "do $$ begin if to_regclass('churngrid.programs') is not null then delete from churngrid.programs; end if; end $$",
  );
  // How far the list had come then. A backup from before there was one has nothing of it
  const has = await here("select to_regclass('churngrid.notes_kept') is not null");
  const last = has === 't' ? Number(await here('select last from churngrid.notes_kept')) : 0;
  await stop();
  await rename(beside, DATABASE);
  process.stdout.write(`The database is back\n${since(all, last).join('\n')}\nNow start ChurnGrid\n`);
}

const tasks: Record<string, () => Promise<unknown>> = {
  keep,
  drill: async () => {
    const result = await drill({ folder, anchors: parts().anchors, scratch: SCRATCH });
    process.stdout.write(`${JSON.stringify(result, undefined, 2)}\n`);
    if (!result.ok) process.exitCode = 1;
  },
  points: async () => {
    const [points, bases, log] = [await folder.points(), await folder.bases(), await folder.log()];
    const { point } = choose(points, bases, log);
    const first = points.sort((a, b) => a.at.getTime() - b.at.getTime()).find((p) => from(p, bases, log)) ?? point;
    process.stdout.write(`From ${first.at.toISOString()} to ${point.at.toISOString()}\n`);
  },
  restore: async () => {
    const until = given[0] === undefined ? undefined : new Date(given[0]);
    if (until && Number.isNaN(until.getTime())) throw new Error('Give the moment as 2026-12-28T14:30:00Z');
    await putBack(until);
  },
  health: async () => {
    const text = await readFile(HEALTH, 'utf8').catch(() => {
      throw new Error('There is no backup yet. Wait a few minutes.');
    });
    const last = new Date(text);
    const age = Date.now() - last.getTime();
    const base = Math.max(0, ...(await folder.bases()).map((b) => b.at.getTime()));
    // Also when it is no time at all
    if (!(age >= 0 && age <= LATE)) throw new Error(`The last backup is from ${last}`);
    if (Date.now() - base > 26 * 3_600_000) throw new Error('The database was not copied for more than a day');
    if ((await folder.lastDrill())?.ok === false) throw new Error('The last drill failed. drills/ says why');
  },
  log: async () => folder.readLog(given[0] ?? '', createWriteStream(given[1] ?? '')),
};
const run = tasks[task];
try {
  if (!run) throw new Error(`There is no task ${task}`);
  await run();
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
}
