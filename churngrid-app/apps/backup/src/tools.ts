import { execFile, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';

const run = promisify(execFile);
/** One of PostgreSQL's own programs. They find the database and its password in their usual settings, such as `PGHOST`. */
export async function tool(program: string, args: string[], signal?: AbortSignal): Promise<string> {
  try {
    const { stdout } = await run(program, args, { maxBuffer: 16 * 1024 * 1024, ...(signal ? { signal } : {}) });
    return stdout.trim();
  } catch (error) {
    // What the program said, without the command line
    const { stderr = '', code } = error as { stderr?: string; code?: unknown };
    throw new Error(`${program}: ${stderr.trim().slice(-500) || `stopped with ${code}`}`);
  }
}
export const ask = (query: string, where: string[] = []) =>
  tool('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '-Atc', query, ...where]);

/**
 * The same for one that reads or writes a stream. `work` gets that stream, and a promise that the program ended well.
 * Fails if either of the two fails.
 */
export async function streamed(
  program: string,
  args: string[],
  work: (stream: { out: Readable; into: Writable; ended: Promise<void> }) => Promise<void>,
): Promise<void> {
  const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let said = '';
  child.stderr.on('data', (text) => {
    said = (said + text).slice(-500);
  });
  const ended = new Promise<void>((done, fail) => {
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? done() : fail(new Error(`${program}: ${said.trim() || code}`))));
  });
  try {
    await Promise.all([ended, work({ out: child.stdout, into: child.stdin, ended })]);
  } finally {
    child.kill();
  }
}
