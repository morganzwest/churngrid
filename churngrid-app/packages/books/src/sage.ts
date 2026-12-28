import { z } from 'zod';
import { BooksError, type Read } from './call.ts';
import { type Books, day, type Invoice, MOST_INVOICES } from './service.ts';

/** Written by what is public about Sage's API (docs/ACCOUNTING.md). Nothing here has met the real service yet. */
const API = 'https://api.accounting.sage.com/v3.1';
const TOKENS = 'https://oauth.accounting.sage.com/token';
const END = 'https://oauth.accounting.sage.com/revoke';
const PAGE = 200;
/** Whatever is not asked for is not sent. */
const ATTRIBUTES = [
  ...['invoice_number', 'contact', 'contact_name', 'date', 'due_date', 'total_amount', 'currency', 'status'],
  ...['last_paid', 'payments_allocations', 'deleted_at'],
];
/** Nobody has to pay these. Any other is a real invoice, whatever it is called. */
const LEFT_OUT = ['DRAFT', 'VOID', 'DECLINED', 'PRO_FORMA'];

const text = z.string().max(1000).nullish();
/** It is sent back in an address or a header. */
const id = z.string().regex(/^[\w-]{1,100}$/);
const Businesses = z.object({ $items: z.array(z.object({ id, name: text })) });
const Contacts = z.object({ $total: z.int().min(0), $items: z.array(z.object({ id, name: text, reference: text })) });
const Invoices = z.object({
  $total: z.int().min(0),
  $items: z.array(
    z.object({
      id,
      invoice_number: text,
      contact: z.object({ id }).nullish(),
      contact_name: text,
      date: text,
      due_date: text,
      last_paid: text,
      payments_allocations: z.array(z.object({ date: text })).nullish(),
      // As 90 or as "90.0"
      total_amount: z.union([z.number(), z.string().regex(/^-?\d{1,15}(\.\d+)?$/)]).transform(Number),
      currency: z.object({ id: text }).nullish(),
      status: z.object({ id: z.string() }),
      deleted_at: text,
    }),
  ),
});

const address = (path: string, asked: Record<string, string | number>) => {
  const url = new URL(`${API}/${path}`);
  for (const [name, value] of Object.entries({ ...asked, items_per_page: PAGE }))
    url.searchParams.set(name, String(value));
  return url.href;
};
const businesses = async (read: Read) => (await read(address('businesses', {}), Businesses)).$items;

export const sage: Books = {
  host: 'api.accounting.sage.com',
  approval(app, back, state) {
    const url = new URL('https://www.sageone.com/oauth2/auth/central');
    const asked = { client_id: app.id, response_type: 'code', scope: 'readonly', redirect_uri: back, state };
    for (const [name, value] of Object.entries({ filter: 'apiv3.1', ...asked })) url.searchParams.set(name, value);
    return url.href;
  },
  exchange: (line, app, code, back) =>
    line.tokens(TOKENS, app, { grant_type: 'authorization_code', code, redirect_uri: back }, 'form'),
  renew: (line, app, refresh) =>
    line.tokens(TOKENS, app, { grant_type: 'refresh_token', refresh_token: refresh }, 'form'),

  async company(read) {
    // An approval opens every company of the person who gave it, and nobody can choose one over there
    const [one, another] = await businesses(read);
    return one && !another ? { id: one.id, name: one.name?.trim() || 'Company in Sage' } : null;
  },
  still: async (read, company) => (await businesses(read)).some((b) => b.id === company),

  async *invoices(read, company, newest = false) {
    const headers = { 'x-business': company };
    // An invoice only says what its contact was called when it was made
    const contacts = new Map<string, z.infer<typeof Contacts>['$items'][number]>();
    let known = 0;
    for (let page = 1, last = 1; page <= last; page++) {
      const asked = { page, attributes: 'name,reference' };
      const { $total, $items } = await read(address('contacts', asked), Contacts, headers);
      if ($total > MOST_INVOICES) throw new BooksError('too-many');
      known = $total;
      last = Math.ceil(known / PAGE);
      for (const contact of $items) contacts.set(contact.id, contact);
    }
    // Sage cannot be asked for an order here. Without one of them its invoices would lose their number, and nobody told
    if (contacts.size < known) throw new BooksError('changed');
    /** Every one that came, also those that are left out. */
    const seen = new Set<string>();
    let of = 0;
    for (let page = 1, last = 1; page <= last; page++) {
      const asked = { page, attributes: ATTRIBUTES.join(','), show_payments_allocations: 'true' };
      const sort = newest ? 'date:desc' : 'created_at:asc';
      const { $total, $items } = await read(address('sales_invoices', { ...asked, sort }), Invoices, headers);
      // One that was removed can hide another between two pages
      if ($total < of) throw new BooksError('changed');
      of = $total;
      if (of > MOST_INVOICES) throw new BooksError('too-many');
      last = Math.ceil(of / PAGE);
      const rows = $items.flatMap((i): Invoice[] => {
        if (seen.has(i.id)) return [];
        seen.add(i.id);
        if (i.deleted_at || LEFT_OUT.includes(i.status.id)) return [];
        const contact = contacts.get(i.contact?.id ?? '');
        // A credit note is no payment, but it settles an invoice too
        const settled = [i.last_paid, ...(i.payments_allocations ?? []).map((p) => p.date)].flatMap(
          (d) => day(d) ?? [],
        );
        const status = i.status.id === 'PAID' ? 'Paid' : 'Unpaid';
        return [
          {
            invoice_id: i.id,
            invoice_number: i.invoice_number || null,
            contact: contact?.name || i.contact_name || null,
            contact_number: contact?.reference?.trim() || null,
            invoice_date: day(i.date),
            due_date: day(i.due_date),
            paid_date: status === 'Paid' ? (settled.sort().at(-1) ?? null) : null,
            amount: i.total_amount,
            currency: i.currency?.id || null,
            status,
          },
        ];
      });
      yield { rows, of };
      if (newest && rows.length) return;
    }
    // Many that were made in the same moment have no order among themselves, and could come twice or not at all
    if (seen.size < of) throw new BooksError('changed');
  },

  async end(line, app, { refresh }) {
    const body = new URLSearchParams({ client_id: app.id, client_secret: app.secret, token: refresh }).toString();
    const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    await line.end({ method: 'POST', url: END, headers, body });
  },
};
