/** What the tests of every accounting system begin with: its stand-in, a real guard, and an approval. */
import { newId } from '@churngrid/contract';
import { Outside } from '@churngrid/egress';
import { type MadeUpBooks, madeUpBooks, startGuard, startTogether } from '@churngrid/testing';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import type { Read } from '../src/call.ts';
import { type App, type BooksProblem, Line, type Tokens } from '../src/index.ts';
import type { Books, Invoice, Service } from '../src/service.ts';

export const BACK = 'https://churngrid.example/books/connected';
interface StandIn {
  app: App;
  books?: MadeUpBooks[];
  asked: string[];
  approve(): { code: string };
  withdraw(): void;
  ca: string;
  services: { host: string; port: number }[];
  stop(): Promise<void>;
}

interface Begun<T extends StandIn> {
  there: T;
  outside: Outside;
  /** For somebody who waits. */
  line: Line;
  /** For a job, which has the patience to try again. */
  job: Line;
  tokens: Tokens;
  /** Approves whatever is in the stand-in now. */
  approve(): Promise<ReturnType<T['approve']>>;
  read(by?: Line, signal?: AbortSignal): Read;
  readonly books: MadeUpBooks;
  every(company: string, newest?: boolean, by?: Line): Promise<Invoice[]>;
}

export function begin<T extends StandIn>(service: Service & Partial<Books>, open: () => Promise<T>): Begun<T> {
  let guard: Awaited<ReturnType<typeof startGuard>>;
  // The rest is there before the first test
  const o = {
    async approve() {
      const back = o.there.approve() as ReturnType<T['approve']>;
      o.tokens = await service.exchange(o.line, o.there.app, back.code, BACK);
      return back;
    },
    read: (by = o.line, signal) =>
      by.read(async (another) => {
        if (another) o.tokens = await service.renew(o.line, o.there.app, o.tokens.refresh);
        return o.tokens.access;
      }, signal),
    get books() {
      const [one] = o.there.books ?? [];
      if (!one) throw new Error('No books');
      return one;
    },
    async every(company, newest, by = o.line) {
      const rows: Invoice[] = [];
      for await (const page of service.invoices?.(o.read(by), company, newest) ?? []) rows.push(...page.rows);
      return rows;
    },
  } as Begun<T>;
  beforeAll(async () => {
    const keys = makeTokenKeys();
    [o.there, guard] = await startTogether([open(), startGuard(keys.publicKey)]);
    o.there.services.map(guard.serve);
    o.outside = new Outside({ guard: guard.address, tokens: new TokenMaker(keys.privateKey), ca: o.there.ca });
    o.line = new Line(o.outside, { org: newId('organisation'), job: null });
    o.job = new Line(o.outside, { ...o.line.behalf, job: newId('job') });
  });
  afterAll(() => Promise.all([o.there?.stop(), guard?.stop()]));
  beforeEach(() => {
    Object.assign(o.there, { fault: undefined, allows: Number.POSITIVE_INFINITY, pause: 1, lasts: 1800 });
    o.there.withdraw();
    if (o.there.books) o.there.books = [madeUpBooks()];
    o.there.asked.length = 0;
  });
  return o;
}

export const problem = (work: Promise<unknown>): Promise<BooksProblem | undefined> =>
  work.then(
    () => undefined,
    (e) => e.problem ?? String(e),
  );
