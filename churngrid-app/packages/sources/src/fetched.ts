import { BOOKS_AT, BooksError, type BooksProblem, sheets } from '@churngrid/books';
import { type ConnectProblem, type FilePass, isBooks } from '@churngrid/contract';
import { EgressError } from '@churngrid/egress';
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
 * Fetches all there is and puts it in one encrypted file, for the reader to open like any other. All of it comes every
 * time, so nothing that was changed or removed over there is ever missed.
 */
export async function gather(
  o: Parts,
  work: Work,
  row: Connection,
  newest = false,
): Promise<{ file: FilePass; of: number }> {
  const item = { kind: 'fetched', connection: row.id } as const;
  const seen = { rows: 0, of: 0 };
  const from = isBooks(row.kind)
    ? invoices(o, work, row, newest, seen)
    : row.kind === 'sheets'
      ? workbook(o, work, row)
      : link(o, work, row);
  await o.store.remove(work.tenant, item);
  try {
    await o.store.write(work.tenant, item, from);
  } catch (error) {
    throw error instanceof BooksError ? new CannotConnect(FAILED[error.problem]) : error;
  }
  if (isBooks(row.kind) && !seen.rows) throw new CannotConnect('nothing-readable');
  return { file: await o.store.pass(work.tenant, item, HOUR), of: seen.of };
}

const approved = (o: Parts, work: Work, row: Connection) => {
  if (!o.approvals) throw new Error('Nothing can be approved here');
  return o.approvals.read(work.tenant, row, work.id, work.signal);
};
/** One call for a thousand of them. */
async function* invoices(o: Parts, work: Work, row: Connection, newest: boolean, seen: { rows: number; of: number }) {
  if (!isBooks(row.kind)) return;
  for await (const page of BOOKS_AT[row.kind].invoices(approved(o, work, row), row.username, newest)) {
    seen.rows += page.rows.length;
    seen.of = page.of;
    work.progress((50 * seen.rows) / Math.max(seen.of, seen.rows, 1));
    yield Buffer.from(page.rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  }
}
async function* workbook(o: Parts, work: Work, row: Connection) {
  yield await sheets.workbook(approved(o, work, row), row.username);
}

/** What a server says when it does not give the file. */
const saidNo = (status: number): ConnectProblem => {
  if (status === 401 || status === 403) return 'sign-in-refused';
  if (status === 429) return 'too-many-connections';
  return status >= 500 ? 'busy' : 'no-such-database';
};
/** A page for people, such as one to sign in on. Some servers call a real file a page, so what is in it decides. */
const PAGE = /^(\xef\xbb\xbf)?\s*<(!|html|head|body|\?xml)/i;

/** The file that a link leads to (FR-179). Nothing says who asks, and nobody hears more than the server itself. */
async function* link(o: Parts, work: Work, row: Connection) {
  const { credential } = row;
  if (!o.outside || !credential) throw new Error('A link that leads nowhere');
  const url = await o.db.withTenant(work.tenant, (tx) =>
    o.vault.open(tx, work.tenant, 'source.credential', credential),
  );
  try {
    const { status, body } = await o.outside.download({ org: work.tenant.orgId, job: work.id }, url);
    let first = true;
    for await (const chunk of body) {
      work.signal.throwIfAborted();
      if (status !== 200) throw new CannotConnect(saidNo(status));
      if (first && PAGE.test(chunk.toString('latin1', 0, 500))) throw new CannotConnect('web-page');
      first = false;
      yield chunk;
    }
    if (status !== 200) throw new CannotConnect(saidNo(status));
  } catch (error) {
    throw error instanceof EgressError ? why(error) : error;
  }
}
function why(error: EgressError): Error {
  switch (error.problem) {
    case 'name-not-found':
    case 'address-refused':
    case 'certificate-refused':
      return new CannotConnect(error.problem);
    case 'port-refused':
    case 'redirect-refused':
    case 'address-not-valid':
      return new CannotConnect('sent-elsewhere');
    case 'answer-too-large':
      return new CannotConnect('too-many-files');
    case 'timed-out':
      return new CannotConnect('no-answer');
    case 'connection-failed':
      return new CannotConnect(error.sent ? 'broken-off' : 'no-answer');
    case 'too-many':
      return new CannotConnect('busy');
    default:
      // Our own guard is to blame, and nothing that somebody entered
      return error;
  }
}
