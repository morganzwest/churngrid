import { randomUUID } from 'node:crypto';
import { startTokens, turns } from './approving.ts';
import { type Said, startStandIn } from './stand-in.ts';
import { type MadeUpBooks, type MadeUpInvoice, madeUpBooks } from './xero.ts';

/*
 * A stand-in for Sage Accounting, on this machine only. It behaves as what is public about it says (docs/ACCOUNTING.md).
 * Nothing here has met the real one, and every company, contact and invoice in it is made up.
 */

export async function startSage() {
  /** What each approval opens: all companies of the person who gave it. */
  const approved = new Map<string, MadeUpBooks[]>();
  const sage = Object.assign(turns(), {
    /** The companies of the person who approves next. */
    books: [madeUpBooks()],
    /** Invoices that a credit note settled and no payment, by their IDs. */
    credited: new Set<string>(),
    approve(): { code: string } {
      const event = randomUUID();
      approved.set(event, sage.books);
      return { code: tokens.code(event) };
    },
    /** Somebody takes ChurnGrid out over there. Everybody does, without the name of a company. */
    withdraw(name?: string) {
      for (const [event, books] of approved) if (!name || books.some((b) => b.name === name)) end(event);
    },
    /** Nobody used the approval for 31 days. */
    forget: () => tokens.refreshes.clear(),
  });
  const tokens = await startTokens<string>(sage, { host: 'oauth.accounting.sage.com', path: '/token', app: 'form' });
  const end = (event: string) => {
    approved.delete(event);
    for (const [token, of] of tokens.refreshes) if (of === event) tokens.refreshes.delete(token);
    // An access token that is out goes on working until it ends, a few minutes later. Here that is at once
    for (const [token, { grant }] of tokens.accesses) if (grant === event) tokens.accesses.delete(token);
  };
  tokens.also('/revoke', (form) => {
    const event = tokens.refreshes.get(form.get('token') ?? '');
    if (!event) return { status: 400, body: { error: 'invalid_request' } };
    end(event);
    return { status: 200, body: { success: 'ok' } };
  });
  const api = await startStandIn('api.accounting.sage.com', (asked) => {
    const { method, url, headers } = asked;
    sage.asked.push(`${method} ${url.pathname}${url.search}`);
    if (sage.fault !== undefined) return sage.fault ? { status: sage.fault } : undefined;
    const all = approved.get(tokens.opens(asked) ?? '');
    if (!all) return { status: 401, body: [{ $severity: 'error', $dataCode: 'AuthenticationError' }] };
    if (method !== 'GET') {
      sage.written.push(`${method} ${url.pathname}`);
      return { status: 200, body: {} };
    }
    const list = <T>(items: T[], page = 1, size = 20): Said => ({
      status: 200,
      body: {
        ...{ $total: items.length, $page: page, $itemsPerPage: size, $back: null },
        $next: page * size < items.length ? `${url.pathname}?page=${page + 1}` : null,
        $items: items.slice((page - 1) * size, page * size),
      },
    });
    const said = Object.fromEntries(url.searchParams);
    const [page, size] = [Number(said.page ?? 1), Number(said.items_per_page ?? 20)];
    if (!(size >= 1 && size <= 200)) return { status: 422 };
    if (url.pathname === '/v3.1/businesses')
      return list(
        all.map(({ id, name }) => ({ id, name, displayed_as: name })),
        page,
        size,
      );
    if (sage.allows-- <= 0) {
      sage.allows = Number.POSITIVE_INFINITY;
      return { status: 429, headers: { 'retry-after': String(sage.pause) } };
    }
    const books = all.find(({ id }) => id === headers['x-business']);
    if (!books) return { status: 403 };
    const wanted = ['id', ...(said.attributes?.split(',') ?? [])];
    const only = (whole: object) => Object.fromEntries(Object.entries(whole).filter(([k]) => wanted.includes(k)));
    if (url.pathname === '/v3.1/contacts')
      return list(
        books.contacts.map((c) =>
          only({ id: c.id, name: c.name, reference: c.number ?? '', bank_account_details: 'made up' }),
        ),
        page,
        size,
      );
    if (url.pathname !== '/v3.1/sales_invoices') return { status: 404 };
    const found = books.invoices.filter((i) => i.type !== 'ACCPAY');
    if (said.sort === 'date:desc') found.sort((a, b) => b.date.localeCompare(a.date));
    const contacts = new Map(books.contacts.map((c) => [c.id, c]));
    const whole = (i: MadeUpInvoice) => ({
      id: i.id,
      displayed_as: i.number,
      invoice_number: i.number,
      contact: { id: i.contact },
      // As they were when it was made
      contact_name: `${contacts.get(i.contact)?.name} (old name)`,
      contact_reference: 'OLD',
      main_address: { address_line_1: 'Somewhere made up' },
      date: i.date,
      due_date: i.due,
      total_amount: i.total.toFixed(1),
      currency: { id: 'GBP', displayed_as: 'Pound Sterling (GBP)' },
      status: { id: i.status ?? (i.paid ? 'PAID' : 'UNPAID') },
      last_paid: sage.credited.has(i.id) ? '' : (i.paid ?? ''),
      payments_allocations: said.show_payments_allocations && i.paid ? [{ date: i.paid, amount: i.total }] : [],
      deleted_at: i.status === 'DELETED' ? `${i.date}T09:00:00Z` : null,
    });
    return list(
      found.map((i) => only(whole(i))),
      page,
      size,
    );
  });
  const all = [tokens.service, api];
  return Object.assign(sage, {
    ca: all.map(({ ca }) => ca).join('\n'),
    services: all,
    stop: async () => void (await Promise.all(all.map((one) => one.stop()))),
  });
}
