/** What an accounting system of any kind has to do in the same way. Each kind runs these against a stand-in of its own. */
import { type App, BOOKS_AT } from '@churngrid/books';
import { BOOKS, type BooksKind } from '@churngrid/contract';
import { eq, schema, sql } from '@churngrid/db';
import { Busy, Outside } from '@churngrid/egress';
import { Notifications } from '@churngrid/notifications';
import { type MadeUpBooks, madeUpBooks, makeMember, startTogether } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Approvals, forgetAll } from '../src/index.ts';
import { everything, fault, settled, somebody, trail, type Workspace } from './start.ts';
import { startTheirs } from './theirs.ts';

/** What the tests need of a stand-in for one service. */
export interface StandIn {
  app: App;
  books: MadeUpBooks[];
  asked: string[];
  /** Calls that would have changed something in the books. */
  written: string[];
  fault: number | undefined;
  allows: number;
  pause: number;
  lasts: number;
  /** Somebody approves ChurnGrid, and goes back with a code, and at some services the company. */
  approve(): { code: string; company?: string };
  withdraw(): void;
  forget(): void;
  ca: string;
  services: { host: string; port: number }[];
  stop(): Promise<void>;
}
const FRESH = { fault: undefined, allows: Number.POSITIVE_INFINITY, pause: 1, lasts: 1800 };

export function accounting(kind: BooksKind, open: () => Promise<StandIn>): void {
  const name = BOOKS[kind];
  let their: Awaited<ReturnType<typeof startTheirs>>;
  let there: StandIn;
  let approvals: Approvals;
  let who: Workspace;
  const apps: Partial<Record<BooksKind, App>> = {};
  beforeAll(async () => {
    [their, there] = await startTogether([startTheirs(() => who, []), open()]);
    const { parts, guard } = their.s;
    there.services.map(guard.serve);
    const outside = new Outside({ guard: guard.address, tokens: parts.tokens, ca: there.ca });
    const { db, vault } = parts;
    apps[kind] = there.app;
    approvals = new Approvals({ db, vault, outside, address: 'http://localhost', apps });
    parts.approvals = approvals;
  });
  afterAll(async () => {
    await their?.stop();
    await there?.stop();
  });
  beforeEach(async () => {
    Object.assign(there, FRESH);
    there.withdraw();
    there.books = [madeUpBooks()];
    there.asked.length = 0;
    who = await somebody(their.s.t.db);
  });

  const books = () => there.books[0] as MadeUpBooks;
  const begun = async () => {
    const { address } = await approvals.begin(who, kind);
    return new URL(address).searchParams.get('state') ?? '';
  };
  const connect = async () => {
    const { id } = await approvals.finish(who, { ...there.approve(), state: await begun() });
    const state = () => their.s.connections.state(who, id);
    await expect.poll(async () => (await state()).status, { timeout: 60_000 }).not.toBe('testing');
    return state();
  };
  const add = async (called: string = name) => {
    const state = await connect();
    const { id } = await their.s.sources.add(who, { connection: state.id, name: called, tables: everything(state) });
    return settled(their.s, who, id);
  };
  /** The connection that the only source uses. */
  const used = async () => {
    const [row] = await their.s.parts.db.withTenant(who, (tx) =>
      tx.select().from(schema.connections).where(eq(schema.connections.status, 'used')),
    );
    if (!row) throw new Error('No source uses a connection');
    return row;
  };
  /** As if a day had passed. */
  const nextDay = async () => {
    await their.s.t.asAdmin((sql) => sql`update churngrid.connections set check_at = now() where check_at is not null`);
    await approvals.checkDue(new AbortController().signal);
  };
  const sealed = () =>
    their.s.t.asAdmin((sql) => sql`select id from churngrid.sealed_values where org_id = ${who.orgId}`);

  describe(name, () => {
    it('is approved over there, looked at, and copied as one table', async () => {
      const state = await connect();
      expect(state).toMatchObject({ kind, name: books().name, status: 'ready', problem: null });
      const [table, more] = state.found?.tables ?? [];
      expect(more).toBeUndefined();
      expect(table).toMatchObject({ name: 'Sales invoices', rows: 144 });
      expect(table?.columns.map((c) => [c.name, c.type])).toEqual([
        ['invoice_id', 'id'],
        ['invoice_number', 'id'],
        ['contact', 'text'],
        ['contact_number', 'id'],
        ['invoice_date', 'date'],
        ['due_date', 'date'],
        ['paid_date', 'date'],
        ['amount', 'number'],
        ['currency', 'category'],
        ['status', 'category'],
      ]);
      const { id } = await their.s.sources.add(who, { connection: state.id, name, tables: everything(state) });
      const page = await settled(their.s, who, id);
      expect(page).toMatchObject({ kind, detail: books().name, status: 'ok', rows: 144, every: 'day' });
      expect(await trail(their.s, who)).toEqual(
        expect.arrayContaining([`ChurnGrid approved in ${name}, to read sales invoices`, 'Copy v1 made, 144 rows']),
      );
      expect((await trail(their.s, who)).join()).not.toContain(books().name);
      expect(there.written).toEqual([]);
      // The file they came in is gone, and so is everything of it outside the copy
      const file = their.s.store.readAll(who, { kind: 'fetched', connection: state.id });
      await expect(file).rejects.toThrow();
    });

    it('is read again each night, with what was paid, sent or taken back since', async () => {
      const { id } = await add();
      expect(await their.sync(id)).toMatchObject({ status: 'ok', same: true, copies: [{ number: 1 }] });
      const open = books().invoices.filter((i) => !i.paid);
      Object.assign(open[0] ?? {}, { paid: '2026-12-20' });
      books().invoices = books().invoices.filter((i) => i !== open[1]);
      expect(await their.sync(id)).toMatchObject({ status: 'ok', rows: 143, copies: [{ number: 2 }, { number: 1 }] });
      expect(await fault(their.s.sources.schedule(who, { id, every: 'hour' }))).toBe(
        'An accounting system is copied once a day at most.',
      );
      // Nothing came of that night at all. The last good copy stays
      books().invoices = [];
      const page = await their.sync(id);
      expect(page).toMatchObject({ status: 'failed', copy: 2 });
      expect(page.problem?.title).toBe(`There are no sales invoices in ${name} yet`);
    });

    it('keeps going through tokens that end all the time, and only ever uses the newest', async () => {
      // Shorter than what is thought too short to use, so that each reading begins with another
      there.lasts = 30;
      const { id } = await add();
      const before = await sealed();
      for (let i = 0; i < 3; i++) expect(await their.sync(id)).toMatchObject({ status: 'ok' });
      const after = await sealed();
      expect(after).toHaveLength(1);
      expect(after).not.toEqual(before);
      // Several at once, of which only one may use up the key to the next
      const row = await used();
      const still = () => BOOKS_AT[kind].still(approvals.read(who, row, null), row.username);
      expect(await Promise.all([still(), still(), still(), still()])).toEqual([true, true, true, true]);
      // And one while the source is removed. Whoever comes first, no key is left behind
      await Promise.allSettled([still(), their.s.sources.remove(who, id), still()]);
      expect(await sealed()).toHaveLength(0);
    });

    it('keeps an approval when a renewal is lost, or when the app of the installation is not accepted', async () => {
      there.lasts = 30;
      const { id } = await add();
      apps[kind] = { ...there.app, secret: 'mistyped' };
      await nextDay();
      expect(await their.s.sources.one(who, id)).toMatchObject({ status: 'ok' });
      const page = await their.sync(id);
      expect(page).toMatchObject({ status: 'failed' });
      expect(page.dueAt).not.toBeNull();
      apps[kind] = there.app;
      expect(await their.sync(id)).toMatchObject({ status: 'ok', problem: null });
      // Nobody waits for a day after a renewal that got no answer
      there.fault = 0;
      const row = await used();
      await expect(BOOKS_AT[kind].still(approvals.read(who, row, null), row.username)).rejects.toThrow('away');
      expect((await used()).checkAt?.getTime()).toBeLessThan(Date.now() + 11 * 60_000);
    });

    it('waits for a limit of a minute, and says so when a day is used up', async () => {
      const { id } = await add();
      there.allows = 1;
      expect(await their.sync(id)).toMatchObject({ status: 'ok' });
      Object.assign(there, { allows: 1, pause: 30_000 });
      const page = await their.sync(id);
      expect(page).toMatchObject({ status: 'failed', ended: false, copy: 1 });
      expect(page.problem?.title).toBe(`${name} is not taking any more requests for now`);
      // It is tried again tomorrow
      expect(page.dueAt).not.toBeNull();
    });

    it('fetches the invoices once, however long the reader has no place', async () => {
      const { id } = await add();
      const { reader } = their.s.parts;
      const { job } = reader;
      let full = 2;
      reader.job = async (...asked) => {
        if (full-- > 0) throw new Busy('Every place is taken');
        return job.apply(reader, asked);
      };
      try {
        there.asked.length = 0;
        await their.sync(id);
        const once = there.asked.length;
        there.asked.length = 0;
        expect(await their.sync(id)).toMatchObject({ status: 'ok' });
        expect(full).toBeLessThan(0);
        expect(there.asked).toHaveLength(once);
      } finally {
        reader.job = job;
      }
    });

    it('notices within a day that somebody took the approval back, and goes on once it is there again', async () => {
      await makeMember(their.s.t, who.orgId, 'analyst', who.actor.id);
      const told = () => new Notifications(their.s.t).list(who, 'analyst');
      const { id } = await add();
      await nextDay();
      expect(await their.s.sources.one(who, id)).toMatchObject({ status: 'ok' });
      // Not to be reached says nothing about the approval
      there.fault = 500;
      await nextDay();
      expect(await their.s.sources.one(who, id)).toMatchObject({ status: 'ok' });
      there.fault = undefined;
      there.withdraw();
      await nextDay();
      const ended = await their.s.sources.one(who, id);
      expect(ended).toMatchObject({ status: 'failed', dueAt: null, ended: true, copy: 1 });
      expect(ended.problem?.title).toBe(`${name} does not let ChurnGrid in`);
      expect(await trail(their.s, who)).toContain(`${name} no longer lets ChurnGrid in`);
      expect(await told()).toMatchObject({ unread: 1, notes: [{ kind: 'source.failed', page: `sources/${id}` }] });
      const asked = there.asked.length;
      await nextDay();
      expect(there.asked).toHaveLength(asked);

      const [first] = there.books;
      there.books = [madeUpBooks(2, 2, 'Another company (made up)')];
      const other = await connect();
      expect(await fault(their.s.sources.reconnect(who, { id, connection: other.id }))).toMatch(
        /^This source is “Harbour IT Support \(made up\)” in .+, and you approved “Another company \(made up\)”/,
      );
      there.books = [first as MadeUpBooks];
      const again = await connect();
      await their.s.sources.reconnect(who, { id, connection: again.id });
      const page = await settled(their.s, who, id);
      expect(page).toMatchObject({ status: 'ok', problem: null });
      expect(page.dueAt).not.toBeNull();
      expect((await told()).unread).toBe(0);
      // The approval was not given back with the sign-in that it took the place of
      expect(await their.sync(id)).toMatchObject({ status: 'ok' });
    });

    it('notices too when nobody had used an approval for a long time', async () => {
      there.lasts = 30;
      const { id } = await add();
      there.forget();
      const page = await their.sync(id);
      expect(page).toMatchObject({ status: 'failed', dueAt: null });
      expect(page.problem?.title).toBe(`${name} does not let ChurnGrid in`);
    });

    it('takes an approval back once only its own source lived by it', async () => {
      const ends = () => there.asked.filter((a) => /^DELETE|revoke/.test(a)).length;
      const [one, two] = [await add('One'), await add('Two')];
      await their.s.sources.remove(who, one.id);
      expect(ends()).toBe(0);
      expect(await their.sync(two.id)).toMatchObject({ status: 'ok' });
      await their.s.sources.remove(who, two.id);
      expect(ends()).toBe(1);
      expect(await sealed()).toHaveLength(0);
      // Nobody can be reached over there, and the tokens are gone from here all the same
      const three = await add('Three');
      there.fault = 0;
      await their.s.sources.remove(who, three.id);
      expect(await sealed()).toHaveLength(0);
      there.fault = undefined;
      const before = ends();
      const left = await connect();
      await their.s.connections.drop(who, left.id);
      expect(ends()).toBe(before + 1);
    });

    it('takes the approvals of a workspace back before it is deleted, and none that another one lives by', async () => {
      const ends = () => there.asked.filter((a) => /^DELETE|revoke/.test(a)).length;
      const left = (of: Workspace) =>
        their.s.t.asAdmin(
          (sql) => sql`select id from churngrid.sealed_values where org_id = ${of.orgId}
            union all select id from churngrid.connections where org_id = ${of.orgId}`,
        );
      const gone = who;
      await add();
      await connect();
      // Another organisation reads the same books
      who = await somebody(their.s.t.db);
      const { id } = await add();
      await forgetAll(their.s.parts, gone);
      expect(ends()).toBe(0);
      expect(await left(gone)).toHaveLength(0);
      expect(await their.sync(id)).toMatchObject({ status: 'ok' });

      await forgetAll(their.s.parts, who);
      expect(ends()).toBe(1);
      expect(await left(who)).toHaveLength(0);
      // Done again, as after a stop half way, there is nothing left to hand back
      await forgetAll(their.s.parts, who);
      expect(ends()).toBe(1);
      // Nobody can be reached over there, and the tokens are gone from here all the same
      await add('Another');
      there.fault = 0;
      await forgetAll(their.s.parts, who);
      expect(await left(who)).toHaveLength(0);
    });

    it('takes a code back once, from the same person in the same workspace', async () => {
      const state = await begun();
      const code = there.approve();
      const gone = 'This approval has run out or was used already. Connect it again.';
      const colleague: Workspace = { ...who, actor: { ...who.actor, id: 'usr_somebody_else' } };
      const elsewhere = await somebody(their.s.t.db);
      expect(await fault(approvals.finish(colleague, { ...code, state }))).toBe(gone);
      expect(await fault(approvals.finish(elsewhere, { ...code, state }))).toBe(gone);
      expect(await fault(approvals.finish(who, { ...code, state: `${state}x` }))).toBe(gone);
      expect(there.asked).toEqual([]);
      await approvals.finish(who, { ...code, state });
      expect(await fault(approvals.finish(who, { ...there.approve(), state }))).toBe(gone);
      // Half an hour is long enough
      const late = await begun();
      await their.s.t.asAdmin(
        (sql) => sql`update churngrid.approval_trips set created_at = now() - interval '31 minutes'`,
      );
      expect(await fault(approvals.finish(who, { ...code, state: late }))).toBe(gone);
    });

    it('says what is wrong while somebody waits', async () => {
      const finish = async (form: object) =>
        fault(approvals.finish(who, { ...there.approve(), state: await begun(), ...form }));
      expect(await finish({ code: 'made up' })).toBe(`${name} no longer accepts this approval. Connect it again.`);
      there.fault = 500;
      expect(await finish({})).toBe(`${name} cannot be reached at this moment. Try again in a few minutes.`);
      there.fault = undefined;
      there.books = [{ ...books(), invoices: [] }];
      const { status, problem } = await connect();
      expect(status).toBe('refused');
      expect(problem?.refusal.title).toBe(`There are no sales invoices in ${name} yet`);
      const { db, vault } = their.s.parts;
      const none = new Approvals({
        db,
        vault,
        outside: { send: () => Promise.reject() },
        address: 'http://x',
        apps: {},
      });
      expect(await fault(none.begin(who, kind))).toBe(
        `${name} cannot be connected here yet. Ask whoever runs ChurnGrid for you to set it up.`,
      );
      const [row] = await db.withTenant(who, (tx) =>
        tx.select({ n: sql<number>`count(*)::int` }).from(schema.sources).where(eq(schema.sources.kind, kind)),
      );
      expect(row?.n).toBe(0);
    });
  });
}
