import { expect, it } from 'vitest';
import { reportPdf } from '../../src/pdf.ts';
import { november, withLarge } from './data.ts';
import { readPdf } from './read.ts';

const of = { number: 7, fingerprint: 'a1b2c3d4e5f60718'.repeat(4) };
const ten = <T>(one: (i: number) => T) => Array.from({ length: 10 }, (_, i) => one(i));

it('can be read aloud: language, title, headings, lists, tables with headers, and the chart in words', async () => {
  const file = await reportPdf(november(), of);
  const { title, language, roles, alts, loose, text, pages } = await readPdf(file);
  expect({ title, language, pages, loose }).toEqual({
    ...{ title: 'Harbour Consulting: November 2026 report', language: 'en-GB' },
    ...{ pages: 2, loose: [] },
  });
  const count = (role: string) => roles.filter((r) => r === role).length;
  expect([count('H1'), count('H2'), count('Table'), count('Figure')]).toEqual([1, 7, 3, 1]);
  expect(count('LI')).toBe(3);
  // Four, five and five columns, and the first cell of each of the 6 + 2 + 3 rows
  expect(count('TH')).toBe(14 + 11);
  // The words of what is cut would be here as well
  expect(alts).toHaveLength(1);
  expect(alts[0]).toContain('1 December 2026: £95,200. After 30 days: £94,100, likely £93,200 to £94,800.');
  expect(text).toContain('Larkfield Dental');
  expect(text).toContain('Fingerprint a1b2c3d4e5f60718');
  const raw = file.toString('latin1');
  for (const said of ['pdfuaid:part>1<', '/Marked true', '/DisplayDocTitle true', '/Scope /Column', '/Scope /Row'])
    expect(raw).toContain(said);
});

it('stays two pages long with full lists, long words and letters that the font lacks', async () => {
  const long = 'Harrington, Oakes and Partners Management Consultants (Northern Region) LLP';
  const top = ten((i) => ({
    ...{ id: `C-${i}`, name: i === 0 ? 'Ελληνικά ΑΕ' : i === 1 ? 'Żółw Papier' : long, owner: long },
    ...{ money: 123_456, chance: 0.5, value: 1_234_567 },
  }));
  const left = ten((i) => ({
    ...{ id: `D-${i}`, name: long, day: '2026-11-12', money: null, chance: null, band: null, joined: false },
  }));
  const contact = {
    ...{ day: '2026-12-01', answer: 'more_leaving' as const, contacts: 60, contacted: 0.3, similar: 0.2 },
    ...{ difference: -0.1, low: -0.2, high: -0.01, money: 900 },
  };
  const full = november({ top, left, contact, untested: [11, 12, 13, 14] });
  const { pages, text, loose } = await readPdf(await reportPdf(full, of));
  expect([pages, loose]).toEqual([2, []]);
  // Two forecasts are more words than one, and stand in the place of the chart
  const large = withLarge(long, { id: 'C-61', name: long });
  const two = await readPdf(await reportPdf({ ...full, ...large }, of));
  expect([two.pages, two.loose]).toEqual([2, []]);
  // Nothing but names is cut, and there is no chart
  expect(new Set(two.alts)).toEqual(new Set([long]));
  expect(two.text).toContain('If it happens, in 3 months');
  // The ID stands for a name that cannot be printed
  expect(text).toContain('C-0');
  expect(text).toContain('Żółw Papier');
  expect(text).toContain('…');
});

it('is quick with a name of thousands of letters, which would fill the memory if each cut was measured', async () => {
  const [top] = november().top;
  if (!top) throw new Error('Nobody');
  const name = 'Wm'.repeat(2000);
  const began = performance.now();
  const { text, pages } = await readPdf(await reportPdf(november({ top: ten(() => ({ ...top, name })) }), of));
  expect(performance.now() - began).toBeLessThan(5000);
  expect(pages).toBe(2);
  expect(text).toContain('…');
});

it('leaves out the columns of money when nobody knows any', async () => {
  const { run, flow, top, left } = november();
  const none = <T extends object>(row: T) => ({ ...row, money: null });
  const data = november({
    run: { ...run, value: null },
    flow: { before: none(flow.before), after: none(flow.after), joined: null, left: none(flow.left) },
    top: top.map((r) => ({ ...r, money: null, value: null })),
    left: left.map(none),
  });
  const { text, alts } = await readPdf(await reportPdf(data, of));
  expect(alts).toHaveLength(1);
  expect(text).toContain('Highest chance to leave');
  expect(text).not.toMatch(/(Pays|Paid) a month/);
});

it('has no names when the report has none, and is the same file every time', async () => {
  const { top, left } = november();
  const plain = november({
    names: false,
    top: top.map((r) => ({ ...r, name: null })),
    left: left.map((r) => ({ ...r, name: null })),
    forecast: null,
  });
  const file = await reportPdf(plain, of);
  const { text } = await readPdf(file);
  expect(text).toContain('C-05');
  expect(text).not.toMatch(/Bright|Larkfield/);
  expect(await reportPdf(plain, of)).toEqual(file);
});
