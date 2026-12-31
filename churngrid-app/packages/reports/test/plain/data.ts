import type { ReportData } from '@churngrid/contract';
import { FIRST } from '@churngrid/settings';

/** The forecast with one made-up client that brings in 42% of the money. */
export const withLarge = (name: string | null, second: { id: string; name: string } | null = null) => {
  const { forecast } = november();
  if (!forecast) throw new Error('No forecast');
  const others = { expected: 53_000, low: 51_000, high: 54_500 };
  return { forecast: { ...forecast, large: { id: 'C-60', name, money: 40_000, chance: 0.3, others, second } } };
};
/** A made-up month of made-up companies. */
export const november = (change: Partial<ReportData> = {}): ReportData => ({
  month: '2026-11',
  workspace: 'Harbour Consulting',
  question: FIRST.question,
  made: '2026-12-02',
  changed: null,
  names: true,
  run: { day: '2026-11-28', version: 4, horizon: 90, records: 118, high: 12, value: 84_300, unvalued: 0 },
  untested: [],
  bands: { high: 0.3, medium: 0.1 },
  earlier: { day: '2026-10-31', high: 10 },
  flow: {
    before: { records: 120, money: 96_000 },
    after: { records: 118, money: 95_200 },
    joined: { records: 2, money: 1_700 },
    left: { records: 4, money: 2_500 },
  },
  left: [
    {
      id: 'C-17',
      name: 'Larkfield Dental',
      day: '2026-11-12',
      money: 1_500,
      chance: 0.42,
      band: 'high',
      joined: false,
    },
    { id: 'C-20', name: 'Osprey Joinery', day: '2026-11-03', money: 600, chance: 0.04, band: 'low', joined: true },
    { id: 'C-88', name: 'Meridian Foods', day: '2026-11-30', money: 400, chance: null, band: null, joined: false },
  ],
  warned: { scored: 3, marked: 2 },
  top: [
    { id: 'C-05', name: 'Bright & Co', owner: 'Priya Nair', money: 4_000, chance: 0.55, value: 26_400 },
    { id: 'C-31', name: 'Quayside Glass', owner: null, money: 2_000, chance: 0.21, value: 5_040 },
  ],
  forecast: {
    day: '2026-12-01',
    version: 4,
    total: 95_200,
    months: [95_200, 94_100, 93_050, 92_000].map((expected, i) => ({
      expected,
      low: expected - i * 900,
      high: expected + i * 700,
    })),
    large: null,
  },
  contact: null,
  past: { day: '2026-08-01', version: 3, horizon: 90, records: 121, expected: 8.6, left: 9 },
  ...change,
});
