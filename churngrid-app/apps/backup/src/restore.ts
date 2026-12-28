import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Folder } from './folder.ts';
import { type Base, choose, lineOf, nameOf, type Point } from './plan.ts';
import { ask, streamed, tool } from './tools.ts';

/** Only programs in this container can reach the database while it is put back. */
const SOCKET = '/tmp';
const HERE = ['-h', SOCKET, '-U', 'postgres', '-d', 'churngrid'];
export const here = (query: string) => ask(query, HERE);

/**
 * Builds the database of one moment in `to`, which has to be empty, and leaves it running. `stop` ends it cleanly, so
 * that a server can start on it as on any other.
 */
export async function restore(
  folder: Folder,
  to: string,
  until?: Date,
): Promise<{ point: Point; base: Base; stop: () => Promise<void> }> {
  const { point, base } = choose(await folder.points(), await folder.bases(), await folder.log(), until);
  await mkdir(to, { recursive: true, mode: 0o700 });
  await streamed('tar', ['-x', '-C', to], ({ into }) => folder.readBase(base, into));
  // Compares every file with the list that was made with the copy
  await tool('pg_verifybackup', ['--no-parse-wal', to]);

  const settings = join(to, 'postgresql.auto.conf');
  const before = await readFile(settings, 'utf8');
  await appendFile(
    settings,
    `
restore_command = 'node ${process.argv[1]} log "%f" "%p"'
recovery_target_name = '${nameOf(point.at)}'
recovery_target_timeline = '${lineOf(point.segment)}'
recovery_target_action = 'promote'
`,
  );
  await writeFile(join(to, 'recovery.signal'), '');
  const log = join(to, 'restore.log');
  const own = `-c listen_addresses= -c unix_socket_directories=${SOCKET} -c hba_file=${join(to, 'pg_hba.conf')}`;
  const stop = async () => {
    await tool('pg_ctl', ['stop', '-D', to, '-m', 'fast', '-w', '-t', '600']);
    await writeFile(settings, before);
    await rm(log, { force: true });
  };
  try {
    await tool('pg_ctl', ['start', '-D', to, '-l', log, '-w', '-t', '7200', '-o', own]);
    // It answers questions before it has reached the point
    while ((await here('select pg_is_in_recovery()')) === 't') await new Promise((next) => setTimeout(next, 500));
  } catch {
    const said = (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').slice(-5).join('\n');
    await stop().catch(() => {});
    throw new Error(`The database did not reach ${point.at.toISOString()}\n${said}`);
  }
  return { point, base, stop };
}
