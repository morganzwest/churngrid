import { BOOKS_AT, BooksError, type BooksProblem } from '@churngrid/books';
import { type ConnectProblem, type FilePass, isBooks } from '@churngrid/contract';
import type { Work } from '@churngrid/queue';
import type { Connection } from './connections.ts';
import type { Parts } from './parts.ts';
import { CannotConnect } from './roles.ts';

/** What the one table of an accounting system is called, in every one of them (FR-140). */
export const INVOICES = 'Sales invoices';
const HOUR = 3600;
const FAILED: Record<BooksProblem, ConnectProblem> = {
  ended: 'sign-in-refused',
  denied: 'sign-in-refused',
  app: 'may-not-read',
  busy: 'too-many-connections',
  away: 'no-answer',
  unclear: 'may-not-read',
  changed: 'broken-off',
  'too-many': 'too-many-files',
};

/**
 * Fetches the invoices and puts them in one encrypted file, for the reader to open like any other. All of them come every
 * time. That is one call for a thousand, and then nothing that was changed or removed over there is ever missed.
 */
export async function gather(
  o: Parts,
  work: Work,
  row: Connection,
  newest = false,
): Promise<{ file: FilePass; of: number }> {
  if (!isBooks(row.kind) || !o.approvals) throw new Error('No accounting system');
  const item = { kind: 'invoices', connection: row.id } as const;
  const pages = BOOKS_AT[row.kind].invoices(
    o.approvals.read(work.tenant, row, work.id, work.signal),
    row.username,
    newest,
  );
  let [rows, of] = [0, 0];
  async function* lines() {
    for await (const page of pages) {
      rows += page.rows.length;
      of = page.of;
      work.progress((50 * rows) / Math.max(of, rows, 1));
      yield Buffer.from(page.rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
    }
  }
  await o.store.remove(work.tenant, item);
  try {
    await o.store.write(work.tenant, item, lines());
  } catch (error) {
    throw error instanceof BooksError ? new CannotConnect(FAILED[error.problem]) : error;
  }
  if (!rows) throw new CannotConnect('nothing-readable');
  return { file: await o.store.pass(work.tenant, item, HOUR), of };
}
