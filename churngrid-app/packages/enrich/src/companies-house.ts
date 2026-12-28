import { EgressError, type Outside } from '@churngrid/egress';
import { z } from 'zod';
import type { Company, Filing } from './judge.ts';

/** Written by its public documentation (docs/COMPANIES-HOUSE.md). Nothing here has met the real service yet. */
export const COMPANIES_HOUSE = 'https://api.company-information.service.gov.uk';

/** Why there is no answer. The words of the other side go nowhere. */
export class NoAnswer extends Error {
  override readonly name = 'NoAnswer';
  /** `unclear` is about one company only, and asking again at once would not help. */
  readonly why: 'refused' | 'busy' | 'away' | 'unclear';
  constructor(why: NoAnswer['why']) {
    super(`Companies House gave no answer: ${why}`);
    this.why = why;
  }
}

const Day = z.iso.date();
const Profile = z.object({
  type: z.string(),
  date_of_creation: Day.optional(),
  date_of_cessation: Day.optional(),
  accounts: z
    .object({
      last_accounts: z.object({ period_end_on: Day.optional(), made_up_to: Day.optional() }).optional(),
      next_accounts: z.object({ due_on: Day.optional(), overdue: z.boolean().optional() }).optional(),
    })
    .optional(),
});
const History = z.object({
  total_count: z.int(),
  items: z
    .array(
      z.object({
        date: Day,
        description: z.string().optional(),
        // A line of another kind can hold anything here
        description_values: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .default([]),
});
const ACCOUNTS = /^accounts-(with|amended-with|dormant)/;
const NOTICE = /^change-account-reference-date/;
/** Far more years than anybody asks about. */
const LINES = 100;

/** What is known of one company, by its number and nothing else. */
export class CompaniesHouse {
  readonly #outside: Outside;
  readonly #org: string;
  readonly #job: string | null;
  readonly #key: string;
  /** How many questions were sent. */
  asked = 0;
  constructor(outside: Outside, { org, job, key }: { org: string; job: string | null; key: string }) {
    this.#outside = outside;
    this.#org = org;
    this.#job = job;
    this.#key = key;
  }

  /** Null when there is no such company. */
  async company(number: string): Promise<{ company: Company; history: Filing[]; whole: boolean } | null> {
    const found = await this.#get(`/company/${number}`, Profile);
    if (!found) return null;
    const { last_accounts: last, next_accounts: next } = found.accounts ?? {};
    const lines = found.accounts
      ? await this.#get(`/company/${number}/filing-history?category=accounts&items_per_page=${LINES}`, History)
      : null;
    return {
      company: {
        type: found.type,
        created: found.date_of_creation ?? null,
        closed: found.date_of_cessation ?? null,
        accounts: found.accounts
          ? {
              last: last?.period_end_on ?? last?.made_up_to ?? null,
              due: next?.due_on ?? null,
              overdue: next?.overdue ?? false,
            }
          : null,
      },
      history: (lines?.items ?? []).flatMap(({ date, description = '', description_values: values = {} }) => {
        const kind = ACCOUNTS.test(description)
          ? 'accounts'
          : NOTICE.exec(description)
            ? description.endsWith('shortened')
              ? 'shortened'
              : 'changed'
            : null;
        const madeUpTo = Day.safeParse(kind === 'accounts' ? values.made_up_date : values.new_date);
        return kind && madeUpTo.success ? [{ kind, filed: date, madeUpTo: madeUpTo.data }] : [];
      }),
      whole: !found.accounts || (lines !== null && lines.items.length >= lines.total_count),
    };
  }

  async #get<T>(path: string, shape: z.ZodType<T>): Promise<T | null> {
    this.asked += 1;
    const answer = await this.#outside
      .send(
        { org: this.#org, job: this.#job },
        {
          method: 'GET',
          url: `${COMPANIES_HOUSE}${path}`,
          // The key is the user name, and there is no password
          headers: {
            authorization: `Basic ${Buffer.from(`${this.#key}:`).toString('base64')}`,
            accept: 'application/json',
          },
        },
        2 * 1024 * 1024,
      )
      .catch((error) => {
        throw error instanceof EgressError ? new NoAnswer('away') : error;
      });
    if (answer.status === 404) return null;
    if (answer.status === 401 || answer.status === 403) throw new NoAnswer('refused');
    if (answer.status === 429) throw new NoAnswer('busy');
    if (answer.status >= 500) throw new NoAnswer('away');
    const read = answer.status === 200 ? shape.safeParse(json(answer.body)) : undefined;
    if (!read?.success) throw new NoAnswer('unclear');
    return read.data;
  }
}
const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
