/** Everything that is said to QuickBooks Online, against a stand-in and through a real guard. */
import { type MadeUpInvoice, madeUpBooks, numberOf, startQuickBooks } from '@churngrid/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Read } from '../src/call.ts';
import { quickbooks } from '../src/quickbooks.ts';
import { BACK, begin, problem } from './start.ts';

const o = begin(quickbooks, startQuickBooks);
let company: string;
const approve = async () => {
  ({ company } = await o.approve());
};
beforeEach(async () => {
  o.there.payments = [];
  await approve();
});
const every = (newest?: boolean, by = o.line) => o.every(company, newest, by);
const one = async (invoice: MadeUpInvoice | undefined) =>
  (await every()).find((row) => row.invoice_id === numberOf(invoice?.id ?? ''));

describe('approving', () => {
  it('asks for the books, and for nothing about whoever approves', () => {
    const { origin, pathname, searchParams } = new URL(quickbooks.approval(o.there.app, BACK, 'a state'));
    expect(origin + pathname).toBe('https://appcenter.intuit.com/connect/oauth2');
    expect(Object.fromEntries(searchParams)).toEqual({
      client_id: o.there.app.id,
      response_type: 'code',
      scope: 'com.intuit.quickbooks.accounting',
      redirect_uri: BACK,
      state: 'a state',
    });
  });

  it('takes the company that came back with the code, and only if the approval is for it', async () => {
    expect(await quickbooks.company(o.read(), o.tokens, company)).toEqual({ id: company, name: o.books.name });
    expect(await problem(quickbooks.company(o.read(), o.tokens, '123456'))).toBe('denied');
    for (const odd of [undefined, '', '12/../13', '1?x=y', `0${company}`])
      expect(await problem(quickbooks.company(o.read(), o.tokens, odd))).toBe('unclear');
  });

  it('gives an approval back, after which nothing opens any more', async () => {
    expect(await quickbooks.still(o.read(), company)).toBe(true);
    await quickbooks.end(o.line, o.there.app, o.tokens, o.read(), company);
    expect(await problem(quickbooks.still(o.read(), company))).toBe('ended');
  });
});

describe('invoices', () => {
  it('come with who, how much, when due and when paid, and nothing else', async () => {
    const [invoice] = o.books.invoices;
    const [customer] = o.books.contacts;
    const rows = await every();
    expect(rows).toHaveLength(144);
    expect(rows.find((r) => r.invoice_id === numberOf(invoice?.id ?? ''))).toEqual({
      invoice_id: numberOf(invoice?.id ?? ''),
      invoice_number: invoice?.number,
      contact: customer?.name,
      contact_number: null,
      invoice_date: invoice?.date,
      due_date: invoice?.due,
      paid_date: invoice?.paid,
      amount: invoice?.total,
      currency: 'GBP',
      status: 'Paid',
    });
    expect(rows.filter((r) => r.status === 'Unpaid').every((r) => r.paid_date === null)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('client.example');
  });

  it('were paid on the day of the last payment, and not before all of it was', async () => {
    const [first] = o.books.invoices;
    const open = o.books.invoices.find((i) => !i.paid);
    const [a, b] = [first?.id ?? '', open?.id ?? ''];
    // Half of it later, one payment for two invoices, and a credit note, which moves no money
    o.there.payments = [
      { on: '2026-12-01', pays: [a, b], total: 60 },
      { on: '2026-12-03', pays: [a], total: 0 },
      { on: '2026-12-02', pays: [a], total: 5 },
    ];
    expect(await one(first)).toMatchObject({ status: 'Paid', paid_date: '2026-12-03' });
    expect(await one(open)).toMatchObject({ status: 'Unpaid', paid_date: null });
  });

  it('leave out void ones, deleted ones and bills', async () => {
    const [a, b, c] = o.books.invoices;
    Object.assign(a ?? {}, { status: 'VOIDED' });
    Object.assign(b ?? {}, { status: 'DELETED' });
    Object.assign(c ?? {}, { type: 'ACCPAY' });
    expect(await every()).toHaveLength(141);
  });

  it('come five hundred at a time, each of them once', async () => {
    o.there.books = [madeUpBooks(210, 12)];
    await approve();
    const rows = await every();
    expect(rows).toHaveLength(2520);
    expect(new Set(rows.map((r) => r.invoice_id)).size).toBe(2520);
    // A look reads only the latest, with whatever was paid since the first of them
    const newest = await every(true);
    expect(newest).toHaveLength(500);
    const known = new Map(rows.map((r) => [r.invoice_id, r]));
    expect(newest.every((r) => r.paid_date === known.get(r.invoice_id)?.paid_date)).toBe(true);
  });

  it('are whole or not there at all when something changes half way', async () => {
    o.there.books = [madeUpBooks(210, 12)];
    await approve();
    const during = async (change: () => void) => {
      const rows: string[] = [];
      for await (const page of quickbooks.invoices(o.read(), company)) {
        if (!rows.length) change();
        rows.push(...page.rows.map((r) => r.invoice_id));
      }
      return rows;
    };
    const first = { ...madeUpBooks(1, 1).invoices[0], id: '00000000-0000-4000-8000-000000000000' };
    const ids = await during(() => o.books.invoices.push(first as MadeUpInvoice));
    expect([new Set(ids).size, ids.length]).toEqual([2520, 2520]);
    const gone = during(() => void o.books.invoices.pop());
    expect(await problem(gone)).toBe('changed');
  });

  it('say when one was paid that is paid while they are read', async () => {
    const [open, half] = o.books.invoices.filter((i) => !i.paid);
    // A part of this one was paid long before
    o.there.payments = [{ on: '2026-10-01', pays: [half?.id ?? ''], total: 1 }];
    const rows = [];
    let calls = 0;
    const read: Read = (url, shape, headers) => {
      // After the payments have been read, and before the invoices
      if (open && half && ++calls === 4) {
        open.status = half.status = 'PAID';
        o.there.payments.push({ on: '2026-12-27', pays: [open.id, half.id], total: 5 });
      }
      return o.read()(url, shape, headers);
    };
    for await (const page of quickbooks.invoices(read, company)) rows.push(...page.rows);
    expect(rows).toHaveLength(144);
    for (const paid of [open, half])
      expect(rows.find((r) => r.invoice_id === numberOf(paid?.id ?? ''))).toMatchObject({
        status: 'Paid',
        paid_date: '2026-12-27',
      });
  });

  it('are none when there are none', async () => {
    o.there.books = [{ ...madeUpBooks(), invoices: [] }];
    await approve();
    expect(await every()).toEqual([]);
    expect(await every(true)).toEqual([]);
  });
});

it('waits when QuickBooks wants a pause, for a job and for nobody else', async () => {
  o.there.allows = 1;
  expect(await every(false, o.job)).toHaveLength(144);
  o.there.allows = 1;
  expect(await problem(every())).toBe('busy');
});

it('never lets a call out that would write in the books', async () => {
  const headers = { authorization: `Bearer ${o.tokens.access}` };
  // A question could be sent with POST too, but then nobody could tell it from a change
  for (const host of ['quickbooks', 'QuickBooks', 'sandbox-quickbooks', 'qb'])
    for (const path of ['invoice', 'invoice?operation=delete', 'query'])
      await expect(
        o.outside.send(
          { org: null, job: null },
          { method: 'POST', url: `https://${host}.api.intuit.com/v3/company/${company}/${path}`, headers },
        ),
      ).rejects.toMatchObject({ problem: 'would-write' });
  expect(o.there.written).toEqual([]);
});
