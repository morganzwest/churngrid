import { PURPOSES, ReportData, reportWords, withoutRecords } from '@churngrid/contract';
import { expect, it } from 'vitest';
import { november, withLarge } from './data.ts';

it('says the month in a few sentences', () => {
  const data = ReportData.parse(november());
  const { title, summary, figures, month } = reportWords(data);
  expect(title).toBe('November 2026 report');
  expect(summary).toEqual([
    '12 clients were at high risk on 28 November 2026, 2 more than on 31 October 2026. All clients together carried £84.3k of value at risk.',
    '4 clients left in November, which together paid £2,500 a month. 2 of the 3 with an earlier score had been marked as medium or high risk.',
    'Monthly revenue from the clients of 1 December 2026 is expected to go from £95.2k to £92k in 3 months, if nothing is done differently.',
  ]);
  expect(figures.map((f) => f.value)).toEqual(['12', '£84.3k', '4', '£95.2k']);
  expect(month).toContainEqual(['Clients', '120', '118', '−2']);
  expect(month).toContainEqual(['Monthly revenue', '£96,000', '£95,200', '−£800']);
});

it('says which versions nobody could test, and reads a report from before that was in it', () => {
  const said = (untested: number[]) => reportWords(november({ untested })).summary.at(-1);
  expect(said([4])).toBe(
    'Version 4 is untested: too few clients that left were in its test to say how good its scores are.',
  );
  expect(said([1, 2, 4])).toBe(
    'Versions 1, 2 and 4 are untested: too few clients that left were in their tests to say how good their scores are.',
  );
  const { untested: _, ...old } = november();
  expect(ReportData.parse(old).untested).toEqual([]);
});

it('leaves out what nobody knows', () => {
  const none = { records: 5, money: null };
  const { summary, figures, month, notes, forecast, top } = reportWords(
    november({
      run: { day: '2026-11-28', version: 1, horizon: 90, records: 5, high: 1, value: null, unvalued: 5 },
      earlier: null,
      flow: { before: none, after: none, joined: null, left: { records: 0, money: null } },
      left: [],
      warned: { scored: 0, marked: 0 },
      forecast: null,
      past: null,
    }),
  );
  expect(summary).toEqual([
    '1 client was at high risk on 28 November 2026. There is no earlier count to compare this with.',
    'No clients left in November.',
  ]);
  expect(top.title).toBe('Highest chance to leave');
  expect(figures.map((f) => f.value)).toEqual(['1', 'Not known', '0', 'Not known']);
  expect(month).toEqual([
    ['Clients', '5', '5', 'No change'],
    ['Clients that left', '', '', '0'],
  ]);
  expect(forecast).toBeNull();
  expect(notes[1]?.text).toContain('The first answer comes 90 days after the first scores.');
});

it('gives two forecasts when one client brings in much of the money', () => {
  const { summary, forecast: said } = reportWords(november(withLarge(null)));
  expect(summary.at(-1)).toBe(
    'C-60 brings in 42% of the monthly revenue of £95.2k. In 3 months that is likely to be about £93k, or £53k without C-60.',
  );
  expect(said?.range).toContain('two figures here and not one');
  expect(said?.either).toEqual([
    { name: 'If it does not happen, in 3 months', value: '£93k', note: 'Likely £91k to £94.5k' },
    { name: 'If it happens, in 3 months', value: '£53k', note: 'Likely £51k to £54.5k' },
  ]);
});

it('mentions contact only once two months in a row say the same', () => {
  const contact = {
    ...{ day: '2026-12-01', contacts: 60, contacted: 0.05, similar: 0.2, money: 900 },
    ...{ difference: 0.15, low: 0.05, high: 0.25 },
  };
  const said = (answer: NonNullable<ReportData['contact']>['answer']) => {
    const { summary, notes } = reportWords(november({ contact: { ...contact, answer } }));
    return `${summary.join(' ')} ${notes[0]?.text}`;
  };
  expect(said('more_staying')).toContain(
    'linked to about 9 clients that stayed, worth roughly £97.2k a year. The true number should be between 3 and 15, 19 times in 20.',
  );
  expect(said('more_leaving')).toContain('left more often than similar ones');
  expect(said('unconfirmed')).toContain('two months in a row');
  for (const answer of ['unconfirmed', 'too_early', 'no_clear_difference'] as const)
    expect(said(answer)).not.toMatch(/linked to|more often/);
});

it('takes a record out of the lists, and what it added to the figures', () => {
  const now = withoutRecords(november(), new Set(['C-17', 'C-05']), '2027-01-09');
  // Whoever is gone may have been at high risk before as well
  expect(now).toMatchObject({
    ...{ changed: '2027-01-09', earlier: null },
    run: { records: 117, high: 11, value: 57_900 },
    flow: { before: { records: 119, money: 94_500 }, left: { records: 3, money: 1_000 } },
    warned: { scored: 2, marked: 1 },
  });
  expect(ReportData.parse(now)).toEqual(now);
  expect(JSON.stringify(now)).not.toMatch(/C-17|C-05|Larkfield|Bright/);
  expect(withoutRecords(november(), new Set(['C-1']), '2027-01-09')).toBeUndefined();
  // Whoever left was there before, and whoever is at medium risk now may not have been then
  for (const id of ['C-17', 'C-31'])
    expect(withoutRecords(november(), new Set([id]), '2027-01-09')?.earlier).toBeNull();
});

it('does not say £0 of somebody whose amount nobody knows', () => {
  const left = { records: 1, money: 0 };
  const data = november({ flow: { ...november().flow, left } });
  expect(reportWords(data).figures[2]).toEqual({ name: 'Left', value: '1', note: 'In November' });
});

it('reads well for another question, and for one record', () => {
  const past = { day: '2026-08-01', version: 3, horizon: 60, records: 100, expected: 5, left: 1 } as const;
  const flow = { ...november().flow, left: { records: 1, money: null } };
  const deals = november({ question: PURPOSES.lost.question, flow, past });
  const { summary, figures, notes } = reportWords(deals);
  expect(summary[1]).toMatch(/^1 deal was lost in November\./);
  expect(figures[2]?.name).toBe('Lost');
  expect(notes[1]?.text).toBe(
    'On 1 August 2026, version 3 expected about 5 of 100 deals to be lost within 60 days. In fact 1 was lost.',
  );
  const none = { ...flow, left: { records: 0, money: null } };
  expect(reportWords({ ...deals, flow: none, changed: '2027-01-09' }).summary[1]).toBe(
    'No deals that were lost in November are listed.',
  );
});

it('drops a forecast that was about the erased record', () => {
  const data = november(withLarge('Tidewater', { id: 'C-61', name: 'Alder & Rowe' }));
  for (const id of ['C-60', 'C-61']) expect(withoutRecords(data, new Set([id]), '2027-01-09')?.forecast).toBeNull();
});

it('takes somebody who came and left in the same month from the new ones, and still adds up', () => {
  const now = withoutRecords(november(), new Set(['C-20']), '2027-01-09');
  expect(now?.flow).toMatchObject({
    ...{ before: { records: 120, money: 96_000 }, after: { records: 118, money: 95_200 } },
    ...{ joined: { records: 1, money: 1_100 }, left: { records: 3, money: 1_900 } },
  });
  // They were not there before the month, so the count of that day is still about the same clients
  expect(now?.earlier).toEqual(november().earlier);
});

it('says it rightly for one, for nobody, and for what nobody knows', () => {
  const one = (change: Partial<ReportData>, money: number | null = 600) => {
    const left = { records: 1, money };
    const data = november({ flow: { ...november().flow, left }, left: november().left.slice(0, 1), ...change });
    return reportWords(data).summary[1];
  };
  const [none, scored] = [
    { scored: 0, marked: 0 },
    { scored: 1, marked: 0 },
  ];
  expect(one({ warned: none })).toBe(
    '1 client left in November, which paid £600 a month. It had not been scored before.',
  );
  expect(one({ warned: scored }, 0)).toBe('1 client left in November. It had not been marked as medium or high risk.');
  const nobody = { flow: { ...november().flow, left: { records: 0, money: 0 } }, left: [] };
  expect(reportWords(november(nobody)).summary[1]).toBe('No clients left in November.');
  // There was one, and nobody may know any more who it was
  const { summary, left } = reportWords(november({ ...nobody, changed: '2027-01-09' }));
  expect(summary[1]).toBe('No clients that left in November are listed.');
  expect(left).toBe('No clients are listed here.');
  const { run, forecast } = november();
  expect(reportWords(november({ run: { ...run, unvalued: 3 } })).summary[0]).toContain(
    'value at risk, without the 3 whose amount is not known.',
  );
  const same = forecast && { ...forecast, months: forecast.months.map((m) => ({ ...m, expected: 95_200.2 })) };
  expect(reportWords(november({ forecast: same })).summary.at(-1)).toContain('is expected to stay at about £95.2k');
});

it('works a change out from the figures that people see', () => {
  const { flow } = november();
  const [before, after] = [
    { records: 5, money: 1_000.4 },
    { records: 5, money: 1_000.6 },
  ];
  expect(reportWords(november({ flow: { ...flow, before, after } })).month).toContainEqual([
    'Monthly revenue',
    '£1,000',
    '£1,001',
    '+£1',
  ]);
});
