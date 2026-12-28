import type { CompanyAnswer } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { type Company, type Filing, judge, months, next } from '../src/judge.ts';

/** How an answer judges one day, as the engine does it: late, not late, or nobody can say. */
function overdue({ from, until, late }: Omit<CompanyAnswer, 'number'>, day: string): boolean | null {
  if (!from || day < from || (until && day > until)) return null;
  return late.some((l) => day >= l.from && (!l.until || day <= l.until));
}
const TODAY = '2026-12-28';
const company = (more: Partial<Company> = {}): Company => ({
  type: 'ltd',
  created: '2015-06-10',
  closed: null,
  accounts: { last: '2025-12-31', due: '2027-09-30', overdue: false },
  ...more,
});
const accounts = (madeUpTo: string, filed: string): Filing => ({ kind: 'accounts', madeUpTo, filed });
/** Each year's accounts up to the end of December, on time. */
const years = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, i) => accounts(`${first + i}-12-31`, `${first + i + 1}-08-01`));

describe('months later', () => {
  it.each([
    ['2025-03-31', 9, '2025-12-31'],
    ['2025-06-30', 9, '2026-03-31'],
    ['2025-05-31', 9, '2026-02-28'],
    ['2023-05-31', 9, '2024-02-29'],
    ['2025-04-05', 9, '2026-01-05'],
    ['2025-12-31', 6, '2026-06-30'],
    ['2025-11-30', 3, '2026-02-28'],
  ])('%s and %i', (day, more, then) => expect(months(day, more)).toBe(then));
});

describe('whether accounts were overdue', () => {
  it('is judged as it was on the day, and not as it is today', () => {
    // For 2023 they were due by the end of September 2024, and came in November
    const history = [...years(2015, 2022), accounts('2023-12-31', '2024-11-12'), ...years(2024, 2025)];
    const given = judge(company(), history, true, TODAY);
    expect(['2024-09-30', '2024-10-01', '2024-11-12', '2024-11-13', TODAY].map((d) => overdue(given, d))).toEqual([
      false,
      true,
      true,
      false,
      false,
    ]);
  });

  it('gives the same for a day as asking on that day would have given', () => {
    const history = [...years(2015, 2022), accounts('2023-12-31', '2024-11-12'), accounts('2024-12-31', '2025-09-30')];
    const now = judge(
      company({ accounts: { last: '2024-12-31', due: '2026-09-30', overdue: true } }),
      history,
      true,
      TODAY,
    );
    for (let day = '2024-01-15'; day < TODAY; day = next(day, 11)) {
      // What was there before that day
      const then = history.filter((f) => f.filed < day);
      const last = then.at(-1)?.madeUpTo ?? '';
      const due = months(months(last, 12), 9);
      const asked = judge(company({ accounts: { last, due, overdue: due < day } }), then, true, day);
      expect([day, overdue(now, day)]).toEqual([day, overdue(asked, day)]);
    }
  });

  it('goes on until they are filed, and asks again when the next ones are due', () => {
    const history = years(2015, 2024);
    const due = (day: string, late: boolean) =>
      judge(company({ accounts: { last: '2024-12-31', due: day, overdue: late } }), history, true, TODAY);
    const still = due('2026-09-30', true);
    expect(still.late).toEqual([{ from: '2026-10-01', until: null }]);
    expect(overdue(still, '2027-06-01')).toBe(true);
    // Nobody can say what happens after the day they are due
    expect(due('2027-01-31', false).until).toBe('2027-01-31');
    // The register has given more time than usual, and says so itself
    expect(due('2026-09-30', false)).toMatchObject({ until: TODAY, late: [] });
  });

  it('gives a public company six months', () => {
    const history = [...years(2015, 2024), accounts('2025-12-31', '2026-08-01')];
    expect(judge(company(), history, true, TODAY).late).toEqual([]);
    // Every year on the first of August, a month too late
    expect(judge(company({ type: 'plc' }), history, true, TODAY).late.at(-1)).toEqual({
      from: '2026-07-01',
      until: '2026-08-01',
    });
  });

  it.each([
    // More than a year long: 21 months from the day it began
    ['2016-06-30', '2017-03-10', '2017-03-11', '2017-03-11'],
    // So long that those would leave less than three months after its end
    ['2016-12-09', '2017-03-10', '2017-03-11', '2017-03-11'],
    ['2016-06-09', '2017-03-09', '2017-03-10', '2017-03-10'],
  ])('knows the first accounts, up to %s, are due by %s', (madeUpTo, onTime, tooLate, from) => {
    const on = (filed: string) =>
      judge(
        company({ accounts: { last: madeUpTo, due: '2027-09-30', overdue: false } }),
        [accounts(madeUpTo, filed)],
        true,
        TODAY,
      );
    expect(on(onTime).late).toEqual([]);
    expect(on(tooLate).late).toEqual([{ from, until: tooLate }]);
    expect(on(onTime).from).toBe('2015-06-10');
  });

  it('gives three months to whoever makes a period shorter', () => {
    const short = [
      ...years(2015, 2023),
      { kind: 'shortened', madeUpTo: '2024-06-30', filed: '2025-03-20' } as const,
      accounts('2024-06-30', '2025-06-20'),
    ];
    const given = company({ accounts: { last: '2024-06-30', due: '2027-03-31', overdue: false } });
    expect(judge(given, short, true, TODAY).late).toEqual([]);
    expect(
      judge(
        given,
        short.filter((f) => f.kind === 'accounts'),
        true,
        TODAY,
      ).late,
    ).toHaveLength(1);
  });

  it('counts accounts that were sent again once, from the first time', () => {
    const history = [...years(2015, 2025), accounts('2023-12-31', '2025-11-01')];
    expect(judge(company(), history, true, TODAY).late).toEqual([]);
  });
});

describe('what the register cannot say', () => {
  const at = (given: Omit<CompanyAnswer, 'number'>, day: string) => overdue(given, day);

  it('is unknown before a year whose accounts are not there', () => {
    const history = [...years(2015, 2019), ...years(2021, 2025)];
    const given = judge(company(), history, true, TODAY);
    expect(at(given, '2020-05-01')).toBeNull();
    expect(at(given, '2022-08-02')).toBe(false);
  });
  it('is unknown before the oldest that was read, when there are more', () => {
    const given = judge(company(), years(2020, 2025), false, TODAY);
    expect(at(given, '2021-08-01')).toBeNull();
    expect(at(given, '2021-08-02')).toBe(false);
  });
  it('is only told for today when the newest accounts are not in the history', () => {
    const newest = { last: '2025-12-31', due: '2026-09-30', overdue: true };
    const given = judge(company({ accounts: newest }), years(2015, 2024), true, TODAY);
    expect([at(given, '2026-12-27'), at(given, TODAY)]).toEqual([null, true]);
  });
  it('is unknown for a company that files no accounts there, and once it has closed', () => {
    expect(judge(company({ accounts: null }), [], true, TODAY)).toMatchObject({ created: '2015-06-10', from: null });
    const closed = judge(company({ closed: '2026-05-01' }), years(2015, 2025), true, TODAY);
    expect([at(closed, '2026-05-01'), at(closed, '2026-05-02')]).toEqual([false, null]);
  });
  it('knows accounts that were never filed as late until the company closed, as for one that is still there', () => {
    const last = { last: '2023-12-31', due: null, overdue: false };
    const gone = judge(company({ closed: '2026-06-01', accounts: last }), years(2015, 2023), true, TODAY);
    const here = judge(
      company({ accounts: { ...last, due: '2025-09-30', overdue: true } }),
      years(2015, 2023),
      true,
      TODAY,
    );
    for (const day of ['2024-05-01', '2025-09-30', '2025-10-01', '2026-06-01'])
      expect([day, at(gone, day)]).toEqual([day, at(here, day)]);
    expect(at(gone, '2026-06-02')).toBeNull();
    // A notice made the last period shorter
    const notice: Filing = { kind: 'shortened', filed: '2024-08-01', madeUpTo: '2024-06-30' };
    const shorter = judge(
      company({ closed: '2026-06-01', accounts: last }),
      [...years(2015, 2023), notice],
      true,
      TODAY,
    );
    expect(shorter.late.at(-1)).toEqual({ from: '2025-04-01', until: '2026-06-01' });
    // Never filed any, and closed after they were due
    const none = company({ closed: '2018-01-01', accounts: { last: null, due: null, overdue: false } });
    expect(judge(none, [], true, TODAY).late).toEqual([{ from: '2017-03-11', until: '2018-01-01' }]);
  });
  it('gives no more time for a period that was made longer', () => {
    const history: Filing[] = [
      ...years(2015, 2023),
      { kind: 'changed', filed: '2025-09-20', madeUpTo: '2025-01-31' },
      accounts('2025-01-31', '2025-12-10'),
    ];
    const firm = company({ accounts: { last: '2025-01-31', due: '2027-01-31', overdue: false } });
    expect(judge(firm, history, true, TODAY).late.at(-1)).toEqual({ from: '2025-11-01', until: '2025-12-10' });
  });
  it('is not late for a company that is too young to have filed any', () => {
    const young = { created: '2026-02-01', accounts: { last: null, due: '2027-11-01', overdue: false } };
    expect(judge(company(young), [], true, TODAY)).toMatchObject({ from: '2026-02-01', until: '2027-11-01', late: [] });
  });
});
