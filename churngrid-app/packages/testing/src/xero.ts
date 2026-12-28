import { randomBytes, randomUUID } from 'node:crypto';
import { startTokens, turns } from './approving.ts';
import { type Asked, type Said, startStandIn } from './stand-in.ts';

/*
 * A stand-in for Xero, on this machine only. It behaves as the public documentation says (docs/ACCOUNTING.md). Nothing
 * here has met the real one, and every company, contact and invoice in it is made up.
 */

export interface MadeUpInvoice {
  id: string;
  number: string;
  contact: string;
  date: string;
  due: string;
  /** When it was paid. Not yet, for null. */
  paid: string | null;
  total: number;
  type?: 'ACCREC' | 'ACCPAY';
  status?: string;
}
export interface MadeUpBooks {
  id: string;
  name: string;
  /** With the number the firm gave them, if any. */
  contacts: { id: string; name: string; number: string | null }[];
  invoices: MadeUpInvoice[];
}
const later = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
/** A firm with an invoice a month for each contact, most of them paid in time. */
export function madeUpBooks(contacts = 12, months = 12, name = 'Harbour IT Support (made up)'): MadeUpBooks {
  const people = Array.from({ length: contacts }, (_, i) => ({
    id: randomUUID(),
    name: `Client ${i + 1} Ltd`,
    number: i % 6 === 5 ? null : `C-${i + 1}`,
  }));
  const invoices = people.flatMap(({ id: contact }, i) =>
    Array.from({ length: months }, (_, m): MadeUpInvoice => {
      const date = new Date(Date.UTC(2026, m - months + 12, 1 + (i % 28))).toISOString().slice(0, 10);
      const due = later(date, 30);
      const paid = m === months - 1 ? null : later(due, i % 5 ? -4 : 21);
      return { id: randomUUID(), number: `INV-${1000 + i * months + m}`, contact, date, due, paid, total: 90 + i };
    }),
  );
  return { id: randomUUID(), name, contacts: people, invoices };
}

const oddDay = (day: string) => `/Date(${Date.parse(day)}+0000)/`;

export async function startXero() {
  /** Approved companies, by the ID of the connection. */
  const approved = new Map<string, { books: MadeUpBooks; event: string }>();
  const xero = Object.assign(turns(), {
    /** The company that somebody approves next, or several. */
    books: [madeUpBooks()],
    /** What came of approving the app: a code to go back with. */
    approve: (): { code: string } => ({ code: tokens.code(connect()) }),
    /** Somebody takes ChurnGrid out of the company, over there. Out of every one, without a name. */
    withdraw(name?: string) {
      for (const [id, { books }] of approved) if (!name || books.name === name) approved.delete(id);
    },
    /** Nobody used the approval for 60 days. */
    forget: () => tokens.refreshes.clear(),
  });
  const connect = () => {
    const event = randomUUID();
    for (const books of xero.books) {
      const known = [...approved].find(([, a]) => a.books.id === books.id);
      approved.set(known?.[0] ?? randomUUID(), { books, event });
    }
    return event;
  };
  const tokens = await startTokens<string>(xero, {
    ...{ host: 'identity.xero.com', path: '/connect/token' },
    // It says inside which approval it is of
    access: (event) =>
      `made-up.${Buffer.from(JSON.stringify({ authentication_event_id: event })).toString('base64url')}.${randomBytes(12).toString('hex')}`,
  });
  const api = await startStandIn('api.xero.com', (asked) => {
    const { method, url, headers } = asked;
    xero.asked.push(`${method} ${url.pathname}${url.search}`);
    if (xero.fault !== undefined) return xero.fault ? { status: xero.fault } : undefined;
    if (!tokens.opens(asked)) return { status: 401, body: { Title: 'Unauthorized' } };
    if (url.pathname === '/Connections' && method === 'GET')
      return {
        status: 200,
        body: [...approved].map(([id, { books, event }]) => ({
          id,
          authEventId: event,
          tenantId: books.id,
          tenantType: 'ORGANISATION',
          tenantName: books.name,
        })),
      };
    if (method === 'DELETE' && approved.delete(url.pathname.replace('/Connections/', ''))) return { status: 204 };
    if (method !== 'GET') {
      xero.written.push(`${method} ${url.pathname}`);
      return { status: 200, body: {} };
    }
    if (xero.allows-- <= 0) {
      xero.allows = Number.POSITIVE_INFINITY;
      return { status: 429, headers: { 'retry-after': String(xero.pause), 'x-rate-limit-problem': 'minute' } };
    }
    const company = [...approved.values()].find(({ books }) => books.id === headers['xero-tenant-id'])?.books;
    if (!company) return { status: 403, body: { Title: 'Forbidden', Detail: 'AuthenticationUnsuccessful' } };
    return answerOf(asked, company);
  });
  return Object.assign(xero, {
    ca: `${tokens.service.ca}\n${api.ca}`,
    services: [tokens.service, api],
    stop: async () => void (await Promise.all([tokens.service.stop(), api.stop()])),
  });
}

function answerOf({ url }: Asked, books: MadeUpBooks): Said {
  const asked = Object.fromEntries(url.searchParams);
  const [page, size] = [Number(asked.page ?? 1), Number(asked.pageSize ?? 100)];
  if (!(size >= 1 && size <= 1000) || !(page >= 1)) return { status: 400, body: { Type: 'ValidationException' } };
  const some = <T, U>(name: string, all: T[], as: (one: T) => U): Said => ({
    status: 200,
    body: {
      Status: 'OK',
      pagination: { page, pageSize: size, pageCount: Math.ceil(all.length / size), itemCount: all.length },
      [name]: all.slice((page - 1) * size, page * size).map(as),
    },
  });
  if (url.pathname === '/api.xro/2.0/Contacts')
    return some('Contacts', books.contacts, ({ id, name, number }) => ({
      ContactID: id,
      ...(number ? { AccountNumber: number } : {}),
      Name: name,
      // Xero sends these too, and nobody here wants them
      EmailAddress: 'somebody@client.example',
      BankAccountDetails: 'made-up-bank-details',
    }));
  if (url.pathname !== '/api.xro/2.0/Invoices') return { status: 404 };
  const statusOf = (i: MadeUpInvoice) => i.status ?? (i.paid ? 'PAID' : 'AUTHORISED');
  const statuses = asked.Statuses?.split(',');
  const type = /^Type=="(\w+)"$/.exec(asked.where ?? '')?.[1];
  const found = books.invoices
    .filter((i) => (!statuses || statuses.includes(statusOf(i))) && (!type || type === (i.type ?? 'ACCREC')))
    .sort((a, b) => (asked.order === 'Date DESC' ? b.date.localeCompare(a.date) : a.id.localeCompare(b.id)));
  const named = new Map(books.contacts.map((c) => [c.id, c.name]));
  return some('Invoices', found, (i) => ({
    Type: i.type ?? 'ACCREC',
    InvoiceID: i.id,
    InvoiceNumber: i.number,
    Contact: { ContactID: i.contact, Name: named.get(i.contact) },
    DateString: `${i.date}T00:00:00`,
    Date: oddDay(i.date),
    DueDateString: `${i.due}T00:00:00`,
    DueDate: oddDay(i.due),
    Status: statusOf(i),
    Total: i.total,
    AmountDue: i.paid ? 0 : i.total,
    CurrencyCode: 'GBP',
    ...(i.paid ? { FullyPaidOnDate: oddDay(i.paid) } : {}),
  }));
}
