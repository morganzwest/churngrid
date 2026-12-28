import { z } from 'zod';
import { BooksError, basic, type Read } from './call.ts';
import { type Books, day, type Invoice, MOST_INVOICES } from './service.ts';

/** Written by Intuit's public documentation (docs/ACCOUNTING.md). Nothing here has met the real service yet. */
const API = 'https://quickbooks.api.intuit.com';
const TOKENS = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const END = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
/** Every line of an invoice comes with it, so the thousand that are allowed could be too much for one answer. */
const PAGE = 500;

const text = z.string().max(1000).nullish();
const About = z.object({ CompanyInfo: z.object({ CompanyName: text }) });
const Count = z.object({ QueryResponse: z.object({ totalCount: z.int().min(0) }) });
const Some = <T extends z.ZodType>(name: string, one: T) =>
  z.object({ QueryResponse: z.record(z.string(), z.unknown()) }).transform((answer, ctx) => {
    // Without any, the list is not there at all
    const read = z.array(one).safeParse(answer.QueryResponse[name] ?? []);
    if (read.success) return read.data;
    ctx.addIssue('Not the list that was asked for');
    return z.NEVER;
  });
const Invoices = Some(
  'Invoice',
  z.object({
    Id: z.string().min(1).max(50),
    DocNumber: text,
    CustomerRef: z.object({ name: text }).nullish(),
    TxnDate: text,
    DueDate: text,
    TotalAmt: z.number(),
    Balance: z.number(),
    CurrencyRef: z.object({ value: text }).nullish(),
  }),
);
const Payments = Some(
  'Payment',
  z.object({
    TxnDate: text,
    Line: z
      .array(z.object({ LinkedTxn: z.array(z.object({ TxnId: z.string(), TxnType: z.string() })).nullish() }))
      .nullish(),
  }),
);

const at = (company: string, path: string) => {
  if (!/^[1-9]\d{0,19}$/.test(company)) throw new BooksError('unclear');
  return `${API}/v3/company/${company}/${path}`;
};
const about = (read: Read, company: string) => read(at(company, `companyinfo/${company}`), About);
const ask = <T>(read: Read, company: string, query: string, shape: z.ZodType<T>) =>
  read(at(company, `query?query=${encodeURIComponent(query)}&minorversion=75`), shape);

/** All of one kind, a page at a time. They are counted before each page, and once more after the last one. */
async function* pages<T>(read: Read, company: string, from: string, order: string, shape: z.ZodType<T[]>) {
  for (let start = 1, of = 0; ; start += PAGE) {
    const { QueryResponse } = await ask(read, company, `select count(*) from ${from}`, Count);
    // One that was removed can hide another between two pages
    if (QueryResponse.totalCount < of) throw new BooksError('changed');
    of = QueryResponse.totalCount;
    if (of > MOST_INVOICES) throw new BooksError('too-many');
    if (start > of) return;
    const query = `select * from ${from} orderby ${order} startposition ${start} maxresults ${PAGE}`;
    yield { some: await ask(read, company, query, shape), of };
  }
}

export const quickbooks: Books = {
  host: 'quickbooks.api.intuit.com',
  approval(app, back, state) {
    const url = new URL('https://appcenter.intuit.com/connect/oauth2');
    // There is no permission that only reads, so what keeps ChurnGrid from writing is ChurnGrid (FR-139)
    const scope = 'com.intuit.quickbooks.accounting';
    const asked = { client_id: app.id, response_type: 'code', scope, redirect_uri: back, state };
    for (const [name, value] of Object.entries(asked)) url.searchParams.set(name, value);
    return url.href;
  },
  exchange: (line, app, code, back) =>
    line.tokens(TOKENS, app, { grant_type: 'authorization_code', code, redirect_uri: back }),
  renew: (line, app, refresh) => line.tokens(TOKENS, app, { grant_type: 'refresh_token', refresh_token: refresh }),

  /** The company comes back with the code. Whoever changes it on the way gets nothing, because the token fits only one. */
  async company(read, _, named = '') {
    const { CompanyInfo } = await about(read, named);
    return { id: named, name: CompanyInfo.CompanyName?.trim() || 'Company in QuickBooks' };
  },
  still: async (read, company) => Boolean(await about(read, company)),

  async *invoices(read, company, newest = false) {
    /** When each invoice was last paid. Only the payments say so. */
    const paid = new Map<string, string>();
    const payments = async (from: string) => {
      for await (const { some } of pages(read, company, from, 'Id', Payments))
        for (const { TxnDate, Line } of some)
          for (const { TxnId, TxnType } of Line?.flatMap((l) => l.LinkedTxn ?? []) ?? []) {
            const on = day(TxnDate);
            if (TxnType === 'Invoice' && on && on > (paid.get(TxnId) ?? '')) paid.set(TxnId, on);
          }
    };
    // A little earlier, because two clocks never agree
    const now = () => new Date(Date.now() - 5 * 60_000).toISOString();
    let since = now();
    if (!newest) await payments('Payment');
    const seen = new Set<string>();
    for await (const { some, of } of pages(read, company, 'Invoice', newest ? 'TxnDate desc' : 'Id', Invoices)) {
      if (newest) {
        const [first] = some.flatMap((i) => day(i.TxnDate) ?? []).sort();
        if (first) await payments(`Payment where TxnDate >= '${first}'`);
      } else {
        // Whatever these say was paid came in before they were read, and maybe after the payments were
        const next = now();
        await payments(`Payment where MetaData.LastUpdatedTime >= '${since}'`);
        since = next;
      }
      const rows: Invoice[] = [];
      for (const i of some) {
        // One that was added meanwhile moves the others along. One that was made void stays, with nothing to pay
        if (seen.has(i.Id) || i.TotalAmt === 0) continue;
        seen.add(i.Id);
        const status = i.Balance === 0 ? 'Paid' : 'Unpaid';
        rows.push({
          invoice_id: i.Id,
          invoice_number: i.DocNumber || null,
          contact: i.CustomerRef?.name || null,
          // QuickBooks Online has none
          contact_number: null,
          invoice_date: day(i.TxnDate),
          due_date: day(i.DueDate),
          paid_date: status === 'Paid' ? (paid.get(i.Id) ?? null) : null,
          amount: i.TotalAmt,
          currency: i.CurrencyRef?.value || null,
          status,
        });
      }
      yield { rows, of };
      if (newest && rows.length) return;
    }
  },

  async end(line, app, { refresh }) {
    const headers = { ...basic(app), 'content-type': 'application/json', accept: 'application/json' };
    await line.end({ method: 'POST', url: END, headers, body: JSON.stringify({ token: refresh }) });
  },
};
