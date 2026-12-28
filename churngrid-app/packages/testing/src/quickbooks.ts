import { startTokens, turns } from './approving.ts';
import { type Said, startStandIn } from './stand-in.ts';
import { type MadeUpBooks, type MadeUpInvoice, madeUpBooks } from './xero.ts';

/*
 * A stand-in for QuickBooks Online, on this machine only. It behaves as the public documentation says
 * (docs/ACCOUNTING.md). Nothing here has met the real one, and every company, customer and invoice in it is made up.
 */

/** Everything has a number over there. */
export const numberOf = (id: string) => String(Number.parseInt(id.replace(/\W/g, '').slice(0, 12), 16));
export interface MadeUpPayment {
  on: string;
  /** The invoices it pays, or part of them. */
  pays: string[];
  /** Nothing, when it only sets a credit note against an invoice. */
  total: number;
}
const isVoid = (i: MadeUpInvoice) => i.status === 'VOIDED';

export async function startQuickBooks() {
  /** The companies in which the app is approved, by their number. */
  const approved = new Map<string, MadeUpBooks>();
  const quickbooks = Object.assign(turns(), {
    /** The company that somebody approves next. Only one can be chosen there. */
    books: [madeUpBooks()],
    /** Payments besides the one that each paid invoice has. */
    payments: [] as MadeUpPayment[],
    approve(): { code: string; company: string } {
      const [books] = quickbooks.books;
      if (!books) throw new Error('No company to approve');
      const company = numberOf(books.id);
      approved.set(company, books);
      return { code: tokens.code(company), company };
    },
    /** Somebody disconnects ChurnGrid over there. In every company, without a name. */
    withdraw(name?: string) {
      for (const [company, books] of approved) if (!name || books.name === name) end(company);
    },
    /** Nobody used the approval for 100 days. */
    forget: () => tokens.refreshes.clear(),
  });
  const tokens = await startTokens<string>(quickbooks, {
    host: 'oauth.platform.intuit.com',
    path: '/oauth2/v1/tokens/bearer',
  });
  const end = (company: string) => {
    approved.delete(company);
    for (const [token, of] of tokens.refreshes) if (of === company) tokens.refreshes.delete(token);
    for (const [token, { grant }] of tokens.accesses) if (grant === company) tokens.accesses.delete(token);
  };
  const developer = await startStandIn('developer.api.intuit.com', (asked) => {
    quickbooks.asked.push(`${asked.method} ${asked.url.pathname}`);
    if (quickbooks.fault !== undefined) return quickbooks.fault ? { status: quickbooks.fault } : undefined;
    if (asked.method !== 'POST' || asked.url.pathname !== '/v2/oauth2/tokens/revoke') return { status: 404 };
    const company = tokens.isApp(asked) && tokens.refreshes.get(JSON.parse(asked.body).token);
    if (!company) return { status: 400 };
    end(company);
    return { status: 200 };
  });
  const api = await startStandIn('quickbooks.api.intuit.com', (asked) => {
    const { method, url } = asked;
    quickbooks.asked.push(`${method} ${url.pathname}${url.search}`);
    if (quickbooks.fault !== undefined) return quickbooks.fault ? { status: quickbooks.fault } : undefined;
    const company = tokens.opens(asked);
    const books = approved.get(company ?? '');
    if (!books) return fault(401, '3200', 'AuthenticationFailed');
    if (method !== 'GET') {
      quickbooks.written.push(`${method} ${url.pathname}`);
      return { status: 200, body: {} };
    }
    const [, named, path] = /^\/v3\/company\/(\d+)\/(.+)$/.exec(url.pathname) ?? [];
    if (named !== company) return fault(403, '3100', 'ApplicationAuthorizationFailed');
    if (path === `companyinfo/${company}`)
      // With its address and telephone number, which nobody here wants
      return { status: 200, body: { CompanyInfo: { CompanyName: books.name, PrimaryPhone: 'made-up-phone' } } };
    if (path !== 'query') return { status: 404 };
    if (quickbooks.allows-- <= 0) {
      quickbooks.allows = Number.POSITIVE_INFINITY;
      // The real one is only known to want a minute. This one says less, so that a test need not wait for that
      return { ...fault(429, '3001', 'ThrottleExceeded'), headers: { 'retry-after': String(quickbooks.pause) } };
    }
    return answerOf(url.searchParams.get('query') ?? '', books, quickbooks.payments);
  });
  const all = [tokens.service, developer, api];
  return Object.assign(quickbooks, {
    ca: all.map(({ ca }) => ca).join('\n'),
    services: all,
    stop: async () => void (await Promise.all(all.map((one) => one.stop()))),
  });
}

const fault = (status: number, code: string, message: string): Said => ({
  status,
  body: { Fault: { Error: [{ Message: message, code }], type: 'AUTHENTICATION' } },
});
const QUERY =
  /^select (\*|count\(\*\)) from (Invoice|Payment)(?: where (?:TxnDate >= '(\d{4}-\d\d-\d\d)'|(MetaData\.LastUpdatedTime) >= '[\d-]+T[\d:.]+Z'))?(?: orderby (Id|TxnDate desc))?(?: startposition (\d+) maxresults (\d+))?$/i;

function answerOf(query: string, books: MadeUpBooks, more: MadeUpPayment[]): Said {
  const [, what, from = '', since = '', changed, order, start = '1', most = '100'] = QUERY.exec(query) ?? [];
  if (!what || Number(start) < 1 || Number(most) > 1000) return fault(400, '4000', 'Error parsing query');
  const named = new Map(books.contacts.map((c) => [c.id, c.name]));
  const all: { Id: string; TxnDate: string }[] =
    from === 'Invoice'
      ? books.invoices
          .filter((i) => i.type !== 'ACCPAY' && i.status !== 'DELETED')
          .map((i) => ({
            Id: numberOf(i.id),
            DocNumber: i.number,
            CustomerRef: { value: numberOf(i.contact), name: named.get(i.contact) },
            BillEmail: { Address: 'somebody@client.example' },
            TxnDate: i.date,
            DueDate: i.due,
            TotalAmt: isVoid(i) ? 0 : i.total,
            Balance: isVoid(i) || i.paid || i.status === 'PAID' ? 0 : i.total,
            CurrencyRef: { value: 'GBP', name: 'British Pound Sterling' },
          }))
      : [
          ...books.invoices.flatMap((i) =>
            i.paid && !isVoid(i) ? [{ on: i.paid, pays: [i.id], total: i.total }] : [],
          ),
          ...more,
        ]
          // The rest of them was there long before
          .filter((p) => !changed || more.includes(p))
          .map(({ on, pays, total }, i) => ({
            Id: String(i + 1),
            TxnDate: on,
            TotalAmt: total,
            Line: pays.map((id) => ({ Amount: total, LinkedTxn: [{ TxnId: numberOf(id), TxnType: 'Invoice' }] })),
          }));
  const found = all
    .filter((one) => one.TxnDate >= since)
    .sort((a, b) => (order === 'Id' ? a.Id.localeCompare(b.Id) : b.TxnDate.localeCompare(a.TxnDate)));
  if (what !== '*') return { status: 200, body: { QueryResponse: { totalCount: found.length } } };
  const some = found.slice(Number(start) - 1, Number(start) - 1 + Number(most));
  // Without any, there is no list
  const list = some.length ? { [from]: some, startPosition: Number(start), maxResults: some.length } : {};
  return { status: 200, body: { QueryResponse: list } };
}
