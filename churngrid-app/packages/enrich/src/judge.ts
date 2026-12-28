import type { CompanyAnswer } from '@churngrid/contract';

/** What the register says about a company today. */
export interface Company {
  type: string;
  created: string | null;
  closed: string | null;
  /** Null for a company that files no accounts there, such as many charities. */
  accounts: {
    /** Up to which day the newest accounts were made. */
    last: string | null;
    /** When the next ones have to be there, and whether they are late. */
    due: string | null;
    overdue: boolean;
  } | null;
}
/** One line of its filing history that says something about accounts. */
export interface Filing {
  /** Accounts, or a notice that a period ends on another day, and whether that made it shorter. */
  kind: 'accounts' | 'shortened' | 'changed';
  /** The day it reached the register. */
  filed: string;
  /** Up to which day the accounts are made, or the new last day of the period. */
  madeUpTo: string;
}

/** A period never lasts longer than 18 months. */
const LONGEST = 18;
/** The latest first accounts can be made up to: 18 months, from the end of the month in which the company began. */
const FIRST = 19;
/** As in the contract. The newest are kept. */
const MOST = 50;

/**
 * Turns the register into days, so that anybody can say how a company stood on any of them (FR-57). The register only
 * says what is late today. For the past, each filing is laid beside the day it was due, by section 442 of the Companies
 * Act 2006. `whole`: nothing was left out of the history.
 */
export function judge(
  company: Company,
  history: Filing[],
  whole: boolean,
  today: string,
): Omit<CompanyAnswer, 'number'> {
  const { created, closed, accounts } = company;
  const base = { created, closed };
  if (!accounts) return { ...base, from: null, until: null, late: [] };
  const filings = firstOfEach(history);
  const known = filings.at(-1)?.madeUpTo;
  // The newest accounts are not in the history, or cannot be read there. What came before them is then not told either
  const gap = accounts.last !== null && (known === undefined || accounts.last > known);
  let from = whole && created ? created : today;
  const late: CompanyAnswer['late'] = [];
  for (const [i, { filed, madeUpTo }] of filings.entries()) {
    const before = filings[i - 1]?.madeUpTo;
    const first = before === undefined && whole && created !== null && madeUpTo <= months(created, FIRST);
    const follows = before !== undefined && madeUpTo <= months(before, LONGEST);
    // Accounts are missing before these, so nobody can say whether those were late. From here on it can be told
    if (!first && !follows) {
      from = next(filed);
      late.length = 0;
      continue;
    }
    const due = dueDay(company, madeUpTo, first ? created : null, shortened(history, madeUpTo));
    // On the day itself nobody knew yet that they would arrive
    if (filed > due) late.push({ from: next(due), until: filed });
  }
  if (gap) {
    from = today;
    late.length = 0;
  }
  if (closed) {
    // Whoever is struck off never files the last ones. They were as late as those of a company that is still there, and
    // nothing here may say in advance which of the two has closed
    // The next period is a year, unless a notice gave it another end
    const end = noticedLast(history, known ?? created ?? '') ?? (known && months(known, 12));
    const due =
      accounts.due ??
      (end
        ? dueDay(company, end, known ? null : created, shortened(history, end))
        : created && months(created, 12 + allowed(company)));
    if (due && due < closed) late.push({ from: next(due), until: closed });
    return { ...base, from, until: closed, late: late.slice(-MOST) };
  }
  const { due, overdue } = accounts;
  if (overdue) late.push({ from: due && due < today ? next(due) : today, until: null });
  // It is asked again on the day after they are due
  return { ...base, from, until: overdue ? null : due && due >= today ? due : today, late: late.slice(-MOST) };
}

/** Accounts can be sent again with corrections. The first time counts. */
function firstOfEach(history: Filing[]): Filing[] {
  const found = new Map<string, Filing>();
  for (const f of history) {
    const other = found.get(f.madeUpTo);
    if (f.kind === 'accounts' && (!other || f.filed < other.filed)) found.set(f.madeUpTo, f);
  }
  return [...found.values()].sort((a, b) => (a.madeUpTo < b.madeUpTo ? -1 : 1));
}
const shortened = (history: Filing[], madeUpTo: string) =>
  history
    .flatMap((f) => (f.kind === 'shortened' && f.madeUpTo === madeUpTo ? [f.filed] : []))
    .sort()
    .at(-1);

/** The end that the newest notice gave to a period after some day. */
const noticedLast = (history: Filing[], after: string) =>
  history
    .filter((f) => f.kind !== 'accounts' && f.madeUpTo > after)
    .sort((a, b) => (a.filed < b.filed ? -1 : 1))
    .at(-1)?.madeUpTo;

/** In months after the end of a period. */
const allowed = ({ type }: Company) => (type === 'plc' ? 6 : 9);
function dueDay(company: Company, madeUpTo: string, created: string | null, noticed: string | undefined): string {
  const days = [months(madeUpTo, allowed(company))];
  if (created && madeUpTo > months(created, 12))
    // A first period of more than a year: counted from a year after the company began, and never less than three months
    days.splice(0, 1, months(created, 12 + allowed(company)), months(madeUpTo, 3));
  // Whoever makes a period shorter has three months from the day they said so
  if (noticed) days.push(months(noticed, 3));
  return days.sort().at(-1) ?? madeUpTo;
}

const text = (day: Date) => day.toISOString().slice(0, 10);
export function next(day: string, days = 1): string {
  return text(new Date(Date.parse(day) + days * 86_400_000));
}
/** The same day some months later. From the last day of a month it is the last day of that month (section 443). */
export function months(day: string, more: number): string {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const last = (m: number) => new Date(Date.UTC(year, m, 0)).getUTCDate();
  const then = month + more;
  const on = date === last(month) ? last(then) : Math.min(date, last(then));
  return text(new Date(Date.UTC(year, then - 1, on)));
}
