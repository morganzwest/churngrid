/** Everything that is said to Xero, against a stand-in and through a real guard. */
import type { EgressError } from '@churngrid/egress';
import { type MadeUpInvoice, madeUpBooks, startXero } from '@churngrid/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Invoice } from '../src/service.ts';
import { xero, xeroDay } from '../src/xero.ts';
import { BACK, begin, problem } from './start.ts';

const o = begin(xero, startXero);
beforeEach(() => o.approve());
const every = (newest?: boolean, by = o.line) => o.every(o.books.id, newest, by);

describe('approving', () => {
  it('asks to read invoices and contacts, and nothing that could write', () => {
    const { origin, pathname, searchParams } = new URL(xero.approval(o.there.app, BACK, 'a state'));
    expect(origin + pathname).toBe('https://login.xero.com/identity/connect/authorize');
    expect(Object.fromEntries(searchParams)).toEqual({
      response_type: 'code',
      client_id: o.there.app.id,
      redirect_uri: BACK,
      scope: 'offline_access accounting.invoices.read accounting.contacts.read',
      state: 'a state',
    });
  });

  it('finds the company of this approval among those of earlier ones', async () => {
    const [first] = o.there.books;
    o.there.books = [madeUpBooks(2, 2, 'Second Company (made up)')];
    await o.approve();
    expect(await xero.company(o.read(), o.tokens)).toEqual({ id: o.books.id, name: 'Second Company (made up)' });
    expect(await xero.still(o.read(), first?.id ?? '')).toBe(true);
    // Nobody can tell which of two was meant, nor of which approval a token is that does not say so
    expect(await xero.company(o.read(), { ...o.tokens, access: 'made up' })).toBeNull();
    o.there.books = [madeUpBooks(2, 2), madeUpBooks(2, 2)];
    await o.approve();
    expect(await xero.company(o.read(), o.tokens)).toBeNull();
  });

  it('knows an approval that has ended from a wrong secret of our own', async () => {
    expect(await problem(xero.exchange(o.line, o.there.app, 'another code', BACK))).toBe('ended');
    expect(await problem(xero.renew(o.line, { ...o.there.app, secret: 'wrong' }, o.tokens.refresh))).toBe('app');
    o.there.forget();
    expect(await problem(xero.renew(o.line, o.there.app, o.tokens.refresh))).toBe('ended');
  });

  it('gives an approval back', async () => {
    const { id } = o.books;
    await xero.end(o.line, o.there.app, o.tokens, o.read(), id);
    expect(await xero.still(o.read(), id)).toBe(false);
    expect(await problem(every())).toBe('denied');
    // A second time there is nothing left to give back
    await xero.end(o.line, o.there.app, o.tokens, o.read(), id);
  });
});

describe('invoices', () => {
  it('come with who, how much, when due and when paid, and nothing else', async () => {
    const [invoice] = o.books.invoices;
    const [contact] = o.books.contacts;
    const rows = await every();
    expect(rows).toHaveLength(144);
    expect(rows.find((r) => r.invoice_id === invoice?.id)).toEqual({
      invoice_id: invoice?.id,
      invoice_number: invoice?.number,
      contact: contact?.name,
      contact_number: contact?.number,
      invoice_date: invoice?.date,
      due_date: invoice?.due,
      paid_date: invoice?.paid,
      amount: invoice?.total,
      currency: 'GBP',
      status: 'Paid',
    });
    expect(rows.filter((r) => r.status === 'Unpaid').every((r) => r.paid_date === null)).toBe(true);
    expect(rows.filter((r) => r.contact_number === null)).toHaveLength(24);
    expect(JSON.stringify(rows)).not.toMatch(/bank|client\.example/);
  });

  it('leave out drafts, void ones and bills', async () => {
    const [a, b, c, d] = o.books.invoices;
    for (const [one, what] of [
      [a, { status: 'DRAFT' }],
      [b, { status: 'VOIDED' }],
      [c, { type: 'ACCPAY' }],
      [d, { status: 'DELETED' }],
    ] as const)
      if (one) Object.assign(one, what);
    expect(await every()).toHaveLength(140);
  });

  it('come a thousand at a time, each of them once', async () => {
    o.there.books = [madeUpBooks(210, 12)];
    o.there.approve();
    const rows = await every();
    expect(new Set(rows.map((r) => r.invoice_id)).size).toBe(2520);
    expect(rows).toHaveLength(2520);
    expect(o.there.asked.filter((a) => a.includes('/Invoices'))).toHaveLength(3);
    const newest = await every(true);
    expect(newest).toHaveLength(1000);
    expect(newest[0]?.invoice_date).toBe(
      rows
        .map((r) => r.invoice_date ?? '')
        .sort()
        .at(-1),
    );
  });

  it('are whole or not there at all when something changes half way', async () => {
    o.there.books = [madeUpBooks(210, 12)];
    o.there.approve();
    const inOrder = () => [...o.books.invoices].sort((a, b) => a.id.localeCompare(b.id));
    const during = async (change: () => void) => {
      const rows: Invoice[] = [];
      for await (const page of xero.invoices(o.read(), o.books.id)) {
        if (!rows.length) change();
        rows.push(...page.rows);
      }
      return rows.map((r) => r.invoice_id);
    };
    // One that comes first moves the others along, so that the last of a page comes twice
    const first = { ...madeUpBooks(1, 1).invoices[0], id: '00000000-0000-4000-8000-000000000000' };
    const ids = await during(() => o.books.invoices.push(first as MadeUpInvoice));
    expect([new Set(ids).size, ids.length]).toEqual([2520, 2520]);
    // One that goes moves the first of the next page into the one that was read already
    const gone = during(() => {
      o.books.invoices = inOrder().slice(1);
    });
    expect(await problem(gone)).toBe('changed');
  });

  it('are not there either when a contact goes half way, which can hide the number of another', async () => {
    const left = [1001, 1000];
    const said = async () => {
      const itemCount = left.shift() ?? 0;
      return { pagination: { page: 1, pageCount: 2, itemCount }, Contacts: [], Invoices: [] } as never;
    };
    const first = xero.invoices(said, o.books.id)[Symbol.asyncIterator]().next();
    expect(await problem(first)).toBe('changed');
  });
});

describe('limits', () => {
  it('waits when Xero wants a pause, and gives up when the day is used up', async () => {
    o.there.allows = 1;
    const started = Date.now();
    expect(await every(false, o.job)).toHaveLength(144);
    expect(Date.now() - started).toBeGreaterThan(900);
    Object.assign(o.there, { allows: 1, pause: 30_000 });
    expect(await problem(every(false, o.job))).toBe('busy');
    // Nobody who looks at a screen is kept waiting
    Object.assign(o.there, { allows: 1, pause: 1 });
    expect(await problem(every())).toBe('busy');
  });

  it('tries a page again when nobody answers for a moment, and stops when the job does', async () => {
    o.there.fault = 502;
    setTimeout(() => {
      o.there.fault = undefined;
    }, 500);
    expect(await every(false, o.job)).toHaveLength(144);
    const stopped = xero.still(o.read(o.job, AbortSignal.abort(new Error('stopped'))), o.books.id);
    await expect(stopped).rejects.toThrow('stopped');
  });

  it('does not go on for ever, however many pages there are said to be', async () => {
    const page = { pagination: { page: 1, pageCount: 1e9, itemCount: 2 }, Contacts: [], Invoices: [] };
    let asked = 0;
    const said = async () => {
      asked += 1;
      return page as never;
    };
    for await (const { rows } of xero.invoices(said, o.books.id)) expect(rows).toEqual([]);
    expect(asked).toBe(4);
  });

  it('gets another token when one ends half way, and asks for one only once', async () => {
    o.there.lasts = 0.0001;
    o.tokens = await xero.renew(o.line, o.there.app, o.tokens.refresh);
    o.there.lasts = 1800;
    expect(await every()).toHaveLength(144);
    o.there.lasts = 0.0001;
    o.tokens = await xero.renew(o.line, o.there.app, o.tokens.refresh);
    expect(await problem(every())).toBe('denied');
  });

  it.each([
    [500, 'away'],
    [0, 'away'],
    [418, 'unclear'],
  ])('says what is wrong when Xero answers with %i', async (fault, wanted) => {
    o.there.fault = fault;
    expect(await problem(every())).toBe(wanted);
  });
});

it('never lets a call out that would write in the books', async () => {
  const headers = { authorization: `Bearer ${o.tokens.access}`, 'xero-tenant-id': o.books.id };
  const calls: [string | undefined, string][] = [
    ['POST', '/api.xro/2.0/Invoices'],
    ['PUT', '/api.xro/2.0/Contacts'],
    ['DELETE', '/api.xro/2.0/Invoices/00000000-0000-4000-8000-000000000000'],
    ['DELETE', '/Connections/../api.xro/2.0/Invoices/00000000-0000-4000-8000-000000000000'],
    ['post', '/api.xro/2.0/Invoices'],
    // What is sent when nobody says how
    [undefined, '/api.xro/2.0/Invoices'],
  ];
  for (const host of ['api.xero.com', 'API.xero.com', 'api.xero.com.'])
    for (const [method, path] of calls)
      await expect(
        o.outside.send({ org: null, job: null }, { ...(method && { method }), url: `https://${host}${path}`, headers }),
      ).rejects.toMatchObject({ problem: 'would-write' } satisfies Partial<EgressError>);
  expect(o.there.written).toEqual([]);
});

it('reads both ways in which Xero writes a day', () => {
  expect(xeroDay('2018-10-20T00:00:00')).toBe('2018-10-20');
  expect(xeroDay('/Date(1539993600000+0000)/')).toBe('2018-10-20');
  expect(xeroDay('/Date(-86400000)/')).toBe('1969-12-31');
  for (const odd of [null, undefined, '', 'soon', '/Date(x)/', '/Date(999999999999999+0000)/'])
    expect(xeroDay(odd)).toBeNull();
});
