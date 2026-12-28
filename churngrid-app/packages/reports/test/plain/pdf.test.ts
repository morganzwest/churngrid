import { expect, it } from 'vitest';
import { reportPdf } from '../../src/pdf.ts';
import { november } from './data.ts';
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
  expect(alts[0]).toContain('Today: £95,200. After 30 days: £94,100, likely £93,200 to £94,800.');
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
    ...{ id: `D-${i}`, name: long, day: '2026-11-12', money: null, chance: null, band: null },
  }));
  const contact = {
    ...{ day: '2026-12-01', answer: 'more_leaving' as const, contacts: 60, contacted: 0.3, similar: 0.2 },
    ...{ difference: -0.1, low: -0.2, high: -0.01, money: 900 },
  };
  const { pages, text, loose } = await readPdf(await reportPdf(november({ top, left, contact }), of));
  expect([pages, loose]).toEqual([2, []]);
  // The ID stands for a name that cannot be printed
  expect(text).toContain('C-0');
  expect(text).toContain('Żółw Papier');
  expect(text).toContain('…');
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
