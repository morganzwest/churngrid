import { randomBytes } from 'node:crypto';
import { type Said, startStandIn } from './stand-in.ts';

/*
 * A stand-in for Companies House, on this machine only. It behaves as the public documentation says
 * (docs/COMPANIES-HOUSE.md). Nothing here has met the real one, and every company in it is made up.
 */

export const COMPANIES_HOUSE_HOST = 'api.company-information.service.gov.uk';

export interface MadeUpCompany {
  type?: string;
  created: string;
  closed?: string;
  /** Up to which day accounts were made, and when they were filed. None at all for a kind that files none. */
  accounts?: [madeUpTo: string, filed: string][];
  /** The new last day of a period, and when that was filed. */
  notices?: [madeUpTo: string, filed: string][];
  next?: { due: string; overdue: boolean };
  /** Says that there are more lines than it gives. */
  more?: boolean;
}
/** A company for any number: every fourth one was late with its accounts for 2024. */
function madeUp(number: string): MadeUpCompany {
  const n = Number(number.replace(/\D/g, ''));
  const first = 2005 + (n % 15);
  const accounts = Array.from({ length: 2025 - first }, (_, i): [string, string] => [
    `${first + i}-12-31`,
    n % 4 === 0 && first + i === 2024 ? '2025-12-10' : `${first + i + 1}-08-14`,
  ]);
  return { created: `${first}-03-12`, accounts, next: { due: '2099-09-30', overdue: false } };
}

export async function startCompaniesHouse() {
  const house = {
    key: `made-up-key-${randomBytes(12).toString('hex')}`,
    /**
     * What it says about a number, instead of what is made up for it. Null: there is no such company. A number: it answers
     * with that status.
     */
    companies: new Map<string, MadeUpCompany | null | number>(),
    /** Every request that arrived, by method and path. */
    asked: [] as string[],
    /** Answers with this status instead, or hangs up for 0. */
    fault: undefined as number | undefined,
    /** How many more questions it answers before it says that these were too many. */
    allows: Number.POSITIVE_INFINITY,
  };
  const server = await startStandIn(COMPANIES_HOUSE_HOST, ({ method, url, headers }): Said | undefined => {
    house.asked.push(`${method} ${url.pathname}${url.search}`);
    if (house.fault !== undefined) return house.fault ? { status: house.fault } : undefined;
    if (headers.authorization !== `Basic ${Buffer.from(`${house.key}:`).toString('base64')}`) return { status: 401 };
    if (house.allows-- <= 0) return { status: 429 };
    const [, number = '', history] = /^\/company\/([A-Z0-9]{8})(\/filing-history)?$/.exec(url.pathname) ?? [];
    const company = house.companies.has(number) ? house.companies.get(number) : madeUp(number);
    if (typeof company === 'number') return { status: company };
    if (method !== 'GET' || !number || !company) return { status: 404, body: { errors: [] } };
    return { status: 200, body: history ? historyOf(company) : profileOf(number, company) };
  });
  return Object.assign(house, server);
}

function profileOf(number: string, c: MadeUpCompany) {
  const last = c.accounts
    ?.map(([day]) => day)
    .sort()
    .at(-1);
  return {
    company_number: number,
    company_name: `MADE UP ${number} LIMITED`,
    company_status: c.closed ? 'dissolved' : 'active',
    type: c.type ?? 'ltd',
    date_of_creation: c.created,
    ...(c.closed ? { date_of_cessation: c.closed } : {}),
    ...(c.accounts
      ? {
          accounts: {
            accounting_reference_date: { day: '31', month: '12' },
            ...(last ? { last_accounts: { period_end_on: last, made_up_to: last, type: 'micro-entity' } } : {}),
            ...(c.next ? { next_accounts: { due_on: c.next.due, overdue: c.next.overdue } } : {}),
          },
        }
      : {}),
    links: { self: `/company/${number}` },
  };
}
function historyOf(c: MadeUpCompany) {
  const line = (date: string, description: string, description_values: object, type: string) => ({
    category: 'accounts',
    date,
    description,
    description_values,
    type,
    transaction_id: randomBytes(8).toString('hex'),
  });
  const items = [
    ...(c.accounts ?? []).map(([made_up_date, filed]) =>
      line(filed, 'accounts-with-accounts-type-micro-entity', { made_up_date }, 'AA'),
    ),
    ...(c.notices ?? []).map(([new_date, filed]) =>
      line(filed, 'change-account-reference-date-company-previous-shortened', { new_date }, 'AA01'),
    ),
  ].sort((a, b) => (a.date < b.date ? 1 : -1));
  return { total_count: items.length + (c.more ? 40 : 0), items_per_page: 100, start_index: 0, items };
}
