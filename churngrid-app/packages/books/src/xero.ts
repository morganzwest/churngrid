import { z } from 'zod';
import { BooksError, type Read } from './call.ts';
import { type Books, type Company, day, type Invoice, MOST_INVOICES } from './service.ts';

/** Written by Xero's public documentation (docs/ACCOUNTING.md). Nothing here has met the real service yet. */
const API = 'https://api.xero.com';
const TOKENS = 'https://identity.xero.com/connect/token';
const PAGE = 1000;
/** Reading only, and only these. `offline_access` is what lets a copy be made at night. */
const SCOPES = ['offline_access', 'accounting.invoices.read', 'accounting.contacts.read'];

const Connections = z.array(
  z.object({
    id: z.guid(),
    tenantId: z.guid(),
    tenantType: z.string(),
    tenantName: z.string().nullish(),
    authEventId: z.string().nullish(),
  }),
);
const Pages = z.object({ page: z.int(), pageCount: z.int().min(0), itemCount: z.int().min(0) });
const text = z.string().max(1000).nullish();
const Invoices = z.object({
  pagination: Pages,
  Invoices: z.array(
    z.object({
      InvoiceID: z.guid(),
      Type: z.string(),
      Status: z.string(),
      InvoiceNumber: text,
      Contact: z.object({ ContactID: text, Name: text }).nullish(),
      DateString: text,
      DueDateString: text,
      FullyPaidOnDate: text,
      Total: z.number(),
      CurrencyCode: text,
    }),
  ),
});
const Contacts = z.object({
  pagination: Pages,
  Contacts: z.array(z.object({ ContactID: z.guid(), AccountNumber: text })),
});

/** However many pages it says there are, none of them is empty. */
const pagesIn = ({ pageCount, itemCount }: z.infer<typeof Pages>) => Math.min(pageCount, itemCount);
/** `2026-03-14T00:00:00`, or `/Date(1773446400000+0000)/` as Xero writes other days. */
export function xeroDay(given: string | null | undefined): string | null {
  const plain = day(given);
  if (plain) return plain;
  const [, ms] = /^\/Date\((-?\d{1,13})([+-]\d{4})?\)\/$/.exec(given ?? '') ?? [];
  const at = new Date(Number(ms));
  return ms && at.getTime() ? at.toISOString().slice(0, 10) : null;
}
/** Which approval a token comes from. Xero writes it into the token, and nothing depends on its being true. */
function eventOf(access: string): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(access.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return typeof claims.authentication_event_id === 'string' ? claims.authentication_event_id : undefined;
  } catch {
    return undefined;
  }
}
const companies = async (read: Read) =>
  // A practice is an accountant's own, and has no invoices
  (await read(`${API}/Connections`, Connections)).filter((c) => c.tenantType === 'ORGANISATION');
const address = (path: string, asked: Record<string, string | number>) => {
  const url = new URL(`/api.xro/2.0/${path}`, API);
  for (const [name, value] of Object.entries(asked)) url.searchParams.set(name, String(value));
  return url.href;
};

export const xero: Books = {
  host: 'api.xero.com',
  approval(app, back, state) {
    const url = new URL('https://login.xero.com/identity/connect/authorize');
    const asked = { response_type: 'code', client_id: app.id, redirect_uri: back, scope: SCOPES.join(' '), state };
    for (const [name, value] of Object.entries(asked)) url.searchParams.set(name, value);
    return url.href;
  },
  exchange: (line, app, code, back) =>
    line.tokens(TOKENS, app, { grant_type: 'authorization_code', code, redirect_uri: back }),
  renew: (line, app, refresh) => line.tokens(TOKENS, app, { grant_type: 'refresh_token', refresh_token: refresh }),

  async company(read, { access }): Promise<Company | null> {
    const all = await companies(read);
    // Those of earlier approvals by the same person are in the list too, and may belong to somebody else here
    const [one, another] = all.filter((c) => c.authEventId && c.authEventId === eventOf(access));
    return one && !another ? { id: one.tenantId, name: one.tenantName?.trim() || 'Company in Xero' } : null;
  },
  still: async (read, company) => (await companies(read)).some((c) => c.tenantId === company),

  async *invoices(read, company, newest = false) {
    const headers = { 'xero-tenant-id': company };
    const numbers = new Map<string, string>();
    let known = 0;
    for (let page = 1, last = 1; page <= last; page++) {
      const asked = { order: 'ContactID ASC', page, pageSize: PAGE, includeArchived: 'true', summaryOnly: 'true' };
      const { pagination, Contacts: some } = await read(address('Contacts', asked), Contacts, headers);
      // As with the invoices below. The one that is hidden would lose its number, and nobody told
      if (pagination.itemCount < known) throw new BooksError('changed');
      known = pagination.itemCount;
      if (known > MOST_INVOICES) throw new BooksError('too-many');
      last = pagesIn(pagination);
      // Much more comes with a contact, such as its address. None of that is kept (FR-139)
      for (const c of some) if (c.AccountNumber?.trim()) numbers.set(c.ContactID, c.AccountNumber.trim());
    }
    const seen = new Set<string>();
    let of: number | undefined;
    for (let page = 1, last = 1; page <= last; page++) {
      const { pagination, Invoices: some } = await read(
        address('Invoices', {
          where: 'Type=="ACCREC"',
          // Not drafts, which nobody has been sent, and not what was deleted or made void
          Statuses: 'AUTHORISED,PAID',
          order: newest ? 'Date DESC' : 'InvoiceID ASC',
          page,
          pageSize: PAGE,
          summaryOnly: 'true',
        }),
        Invoices,
        headers,
      );
      // One that was removed can hide another between two pages
      if (pagination.itemCount < (of ?? 0)) throw new BooksError('changed');
      of = pagination.itemCount;
      if (of > MOST_INVOICES) throw new BooksError('too-many');
      last = newest ? 1 : pagesIn(pagination);
      const rows = some.flatMap((i): Invoice[] => {
        // One that was added meanwhile moves the others along, and the last of a page comes again
        if (seen.has(i.InvoiceID) || i.Type !== 'ACCREC' || !['AUTHORISED', 'PAID'].includes(i.Status)) return [];
        seen.add(i.InvoiceID);
        return [
          {
            invoice_id: i.InvoiceID,
            invoice_number: i.InvoiceNumber || null,
            contact: i.Contact?.Name || null,
            contact_number: numbers.get(i.Contact?.ContactID ?? '') ?? null,
            invoice_date: xeroDay(i.DateString),
            due_date: xeroDay(i.DueDateString),
            paid_date: i.Status === 'PAID' ? xeroDay(i.FullyPaidOnDate) : null,
            amount: i.Total,
            currency: i.CurrencyCode || null,
            status: i.Status === 'PAID' ? 'Paid' : 'Unpaid',
          },
        ];
      });
      yield { rows, of };
    }
  },

  async end(line, _, { access }, read, company) {
    const found = (await companies(read)).find((c) => c.tenantId === company);
    if (!found) return;
    const url = `${API}/Connections/${found.id}`;
    await line.end({ method: 'DELETE', url, headers: { authorization: `Bearer ${access}` } });
  },
};
