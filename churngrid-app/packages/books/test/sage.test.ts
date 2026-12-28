/** Everything that is said to Sage Accounting, against a stand-in and through a real guard. */
import { madeUpBooks, startSage } from '@churngrid/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Read } from '../src/call.ts';
import { sage } from '../src/sage.ts';
import { BACK, begin, problem } from './start.ts';

const o = begin(sage, startSage);
beforeEach(() => o.approve());
const every = (newest?: boolean, by = o.line) => o.every(o.books.id, newest, by);

describe('approving', () => {
  it('asks to read, and for nothing more', () => {
    const { origin, pathname, searchParams } = new URL(sage.approval(o.there.app, BACK, 'a state'));
    expect(origin + pathname).toBe('https://www.sageone.com/oauth2/auth/central');
    expect(Object.fromEntries(searchParams)).toEqual({
      filter: 'apiv3.1',
      client_id: o.there.app.id,
      response_type: 'code',
      scope: 'readonly',
      redirect_uri: BACK,
      state: 'a state',
    });
  });

  it('takes the only company of whoever approved, and guesses at none of several', async () => {
    expect(await sage.company(o.read(), o.tokens)).toEqual({ id: o.books.id, name: o.books.name });
    o.there.books = [madeUpBooks(2, 2), madeUpBooks(2, 2)];
    await o.approve();
    expect(await sage.company(o.read(), o.tokens)).toBeNull();
  });

  it('says who the app is in the form, and knows a wrong secret from an approval that has ended', async () => {
    expect(await problem(sage.renew(o.line, { ...o.there.app, secret: 'wrong' }, o.tokens.refresh))).toBe('app');
    const { refresh } = o.tokens;
    o.tokens = await sage.renew(o.line, o.there.app, refresh);
    expect(await problem(sage.renew(o.line, o.there.app, refresh))).toBe('ended');
  });

  it('gives an approval back, after which nothing opens any more', async () => {
    const { id } = o.books;
    expect(await sage.still(o.read(), id)).toBe(true);
    await sage.end(o.line, o.there.app, o.tokens, o.read(), id);
    expect(await problem(sage.still(o.read(), id))).toBe('ended');
  });
});

describe('invoices', () => {
  it('come with who, how much, when due and when paid, and nothing else is asked for', async () => {
    const [invoice] = o.books.invoices;
    const [contact] = o.books.contacts;
    const rows = await every();
    expect(rows).toHaveLength(144);
    expect(rows[0]).toEqual({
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
    expect(o.there.asked.join()).not.toMatch(/address|bank|attributes=all/);
  });

  it('leave out what nobody has to pay, and keep what is only paid in part or argued about', async () => {
    const statuses = ['DRAFT', 'VOID', 'DECLINED', 'PRO_FORMA', 'DELETED', 'PART_PAID', 'DISPUTED'];
    statuses.forEach((status, i) => {
      Object.assign(o.books.invoices[i] ?? {}, { status });
    });
    const rows = await every();
    expect(rows).toHaveLength(139);
    expect(rows.slice(0, 2)).toMatchObject([
      { status: 'Unpaid', paid_date: null },
      { status: 'Unpaid', paid_date: null },
    ]);
  });

  it('are settled by a credit note too, on the day of that', async () => {
    const [invoice] = o.books.invoices;
    o.there.credited.add(invoice?.id ?? '');
    expect((await every())[0]).toMatchObject({ status: 'Paid', paid_date: invoice?.paid });
  });

  it('are found behind a page of drafts', async () => {
    o.there.books = [madeUpBooks(50, 12)];
    await o.approve();
    for (const i of o.books.invoices.toSorted((a, b) => b.date.localeCompare(a.date)).slice(0, 200)) i.status = 'DRAFT';
    expect(await every(true)).toHaveLength(200);
  });

  it('come two hundred at a time, each of them once, and whole or not at all', async () => {
    o.there.books = [madeUpBooks(50, 12)];
    await o.approve();
    const rows = await every();
    expect(new Set(rows.map((r) => r.invoice_id)).size).toBe(600);
    expect(o.there.asked.filter((a) => a.includes('/sales_invoices'))).toHaveLength(3);
    expect(await every(true)).toHaveLength(200);
    const gone = async () => {
      for await (const _ of sage.invoices(o.read(), o.books.id)) o.books.invoices.shift();
    };
    expect(await problem(gone())).toBe('changed');
    // One that never came, as when many were made in the same moment and have no order
    const missing = async (list: string) => {
      const short: Read = async (url, shape, headers) => {
        const page = await o.read()(url, shape, headers);
        if (url.includes(list)) Object.assign(page as object, { $total: 145 });
        return page;
      };
      for await (const _ of sage.invoices(short, o.books.id));
    };
    o.there.books = [madeUpBooks()];
    await o.approve();
    expect(await problem(missing('sales_invoices'))).toBe('changed');
    expect(await problem(missing('contacts'))).toBe('changed');
  });

  it('go on through tokens that last a few minutes', async () => {
    o.there.lasts = 0.0001;
    o.tokens = await sage.renew(o.line, o.there.app, o.tokens.refresh);
    o.there.lasts = 300;
    expect(await every()).toHaveLength(144);
  });
});

it('never lets a call out that would write in the books', async () => {
  const headers = { authorization: `Bearer ${o.tokens.access}`, 'x-business': o.books.id };
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
    await expect(
      o.outside.send(
        { org: null, job: null },
        { method, url: 'https://api.accounting.sage.com/v3.1/sales_invoices', headers },
      ),
    ).rejects.toMatchObject({ problem: 'would-write' });
  expect(o.there.written).toEqual([]);
});
