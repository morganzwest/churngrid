import { ReportData, reportWords, withoutRecords } from '@churngrid/contract';
import { expect, it } from 'vitest';
import { november } from './data.ts';

it('says the month in a few sentences', () => {
  const data = ReportData.parse(november());
  const { title, summary, figures, month } = reportWords(data);
  expect(title).toBe('November 2026 report');
  expect(summary).toEqual([
    '12 clients were at high risk on 28 November 2026, 2 more than on 31 October 2026. All clients together carried £84.3k of value at risk.',
    '4 clients left in November, taking £2,500 of monthly revenue with them. 2 of the 3 with an earlier score had been marked as medium or high risk.',
    'Monthly revenue from the clients of 1 December 2026 is expected to go from £95.2k to £92k in 3 months, if nothing is done differently.',
  ]);
  expect(figures.map((f) => f.value)).toEqual(['12', '£84.3k', '4', '£95.2k']);
  expect(month).toContainEqual(['Clients', '120', '118', '−2']);
  expect(month).toContainEqual(['Monthly revenue', '£96,000', '£95,200', '−£800']);
});

it('leaves out what nobody knows', () => {
  const none = { records: 5, money: null };
  const { summary, figures, month, notes, forecast } = reportWords(
    november({
      run: { day: '2026-11-28', version: 1, records: 5, high: 1, value: null },
      earlier: null,
      flow: { before: none, after: none, joined: null, left: { records: 0, money: null } },
      left: [],
      warned: { scored: 0, marked: 0 },
      forecast: null,
      past: null,
    }),
  );
  expect(summary).toEqual(['1 client was at high risk on 28 November 2026.', 'No clients left in November.']);
  expect(figures.map((f) => f.value)).toEqual(['1', 'Not known', '0', 'Not known']);
  expect(month).toEqual([
    ['Clients', '5', '5', 'No change'],
    ['Clients who left', '', '', '0'],
  ]);
  expect(forecast).toBeNull();
  expect(notes[1]?.text).toContain('Nobody can say yet');
});

it('gives two forecasts when one client brings in much of the money', () => {
  const { forecast } = november();
  if (!forecast) throw new Error('No forecast');
  const large = {
    ...{ id: 'C-05', name: null, money: 40_000, chance: 0.3 },
    ...{ others: { expected: 53_000, low: 51_000, high: 54_500 }, second: null },
  };
  const { summary, forecast: said } = reportWords(november({ forecast: { ...forecast, large } }));
  expect(summary.at(-1)).toBe(
    'C-05 brings in 42% of the monthly revenue of £95.2k. In 3 months that is likely to be about £93k if they stay, and £53k if they leave.',
  );
  expect(said?.range).toContain('too narrow');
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
    'linked to about 9 clients who stayed, worth roughly £97.2k a year. The likely range is 3 to 15.',
  );
  expect(said('more_leaving')).toContain('left more often than similar ones');
  expect(said('unconfirmed')).toContain('two months in a row');
  for (const answer of ['unconfirmed', 'too_early', 'no_clear_difference'] as const)
    expect(said(answer)).not.toMatch(/linked to|more often/);
});

it('takes a record out of the lists, and what it added to the figures', () => {
  const now = withoutRecords(november(), new Set(['C-17', 'C-05']), '2027-01-09');
  expect(now).toMatchObject({
    changed: '2027-01-09',
    run: { records: 117, high: 11, value: 57_900 },
    flow: { before: { records: 119, money: 94_500 }, left: { records: 3, money: 1_000 } },
    warned: { scored: 2, marked: 1 },
  });
  expect(ReportData.parse(now)).toEqual(now);
  expect(JSON.stringify(now)).not.toMatch(/C-17|C-05|Larkfield|Bright/);
  expect(withoutRecords(november(), new Set(['C-1']), '2027-01-09')).toBeUndefined();
});

it('drops a forecast that was about the erased record', () => {
  const { forecast } = november();
  if (!forecast) throw new Error('No forecast');
  const large = {
    ...{ id: 'C-60', name: 'Tidewater', money: 40_000, chance: 0.3 },
    ...{ others: { expected: 1, low: 1, high: 1 }, second: { id: 'C-61', name: 'Alder & Rowe' } },
  };
  for (const id of ['C-60', 'C-61'])
    expect(
      withoutRecords(november({ forecast: { ...forecast, large } }), new Set([id]), '2027-01-09')?.forecast,
    ).toBeNull();
});
