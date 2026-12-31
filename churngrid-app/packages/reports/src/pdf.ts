import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  capital,
  chanceOf,
  dayName,
  pounds,
  type ReportData,
  reportName,
  reportWords,
  short,
  shortDay,
} from '@churngrid/contract';
import PDFDocument from 'pdfkit';

/** An image has nothing but the program, and beside it these two files. */
function fonts() {
  const folder =
    process.env.CHURNGRID_FONTS ??
    fileURLToPath(new URL('.', import.meta.resolve('@expo-google-fonts/hanken-grotesk/package.json')));
  return {
    regular: join(folder, '400Regular', 'HankenGrotesk_400Regular.ttf'),
    bold: join(folder, '700Bold', 'HankenGrotesk_700Bold.ttf'),
  };
}

const [INK, GREY, LINE, PALE, BLUE, SKY] = ['#16181d', '#545a68', '#cdd1d8', '#f1f2f4', '#0079a3', '#cbe4ed'];
const [LEFT, TOP, BOTTOM] = [48, 48, 780];
type Element = PDFKit.PDFStructureElement;
interface Style {
  size?: number;
  bold?: boolean;
  color?: string;
  align?: 'left' | 'right' | 'center';
}
/** What the library takes and its types do not know yet. */
interface How {
  scope?: 'Column' | 'Row';
  actual?: string;
  alt?: string;
  bbox?: number[];
}
interface Column {
  title: string;
  x: number;
  width: number;
  number?: boolean;
}

/**
 * The report on paper, for people who have no account. It is tagged as PDF/UA asks for: a program that reads it aloud finds
 * the language, headings, lists, tables with their headers, and the chart in words, in the order in which it is read.
 */
export async function reportPdf(data: ReportData, of: { number: number; fingerprint: string }): Promise<Buffer> {
  const words = reportWords(data);
  const { question } = data;
  const { regular, bold } = fonts();
  const doc = new PDFDocument({
    ...{ size: 'A4', margin: 0, bufferPages: true, font: regular },
    ...{
      pdfVersion: '1.7',
      subset: 'PDF/UA' as PDFKit.Mixins.PDFSubsets,
      tagged: true,
      lang: 'en-GB',
      displayTitle: true,
    },
    info: {
      Title: `${data.workspace}: ${words.title}`,
      Author: 'ChurnGrid',
      // The same report always gives the same file
      CreationDate: new Date(data.changed ?? data.made),
    },
  });
  const parts: Buffer[] = [];
  doc.on('data', (part: Buffer) => parts.push(part));
  const ended = new Promise<void>((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  doc.registerFont('regular', regular).registerFont('bold', bold);
  const root = doc.struct('Document');
  doc.addStructure(root);
  const width = doc.page.width - 2 * LEFT;
  let y = TOP;

  const styled = ({ size = 10, bold = false, color = INK }: Style) =>
    doc
      .font(bold ? 'bold' : 'regular')
      .fontSize(size)
      .fillColor(color);
  /** Lines and boxes that only a person who sees them needs. */
  const drawn = (draw: () => void) => {
    doc.markContent('Artifact', { type: 'Layout' });
    draw();
    doc.endMarkedContent();
  };
  /** One piece of text in the structure. The true text is read aloud, also where the font lacks a letter or it is cut. */
  const tagged = (parent: Element, tag: string, text: string, draw: (shown: string) => void, how: How = {}) => {
    const shown = [...text].map((c) => (has(doc, c) ? c : '?')).join('');
    const options: object = { ...how, ...(shown === text ? {} : { actual: text }) };
    parent.add(doc.struct(tag, options, () => draw(shown)));
  };
  const room = (needed: number) => {
    if (y + needed <= BOTTOM) return;
    doc.addPage();
    y = TOP;
  };
  const paragraph = (text: string, style: Style = {}, { tag = 'P', parent = root, x = LEFT, after = 6 } = {}) => {
    styled(style);
    const how = { width: width - (x - LEFT), lineGap: 3 };
    const height = doc.heightOfString(text, how);
    room(height);
    tagged(parent, tag, text, (shown) => styled(style).text(shown, x, y, how));
    y += height + after;
  };
  const heading = (text: string, needed = 60) => {
    room(needed);
    paragraph(text, { size: 13, bold: true }, { tag: 'H2', after: 3 });
  };
  /** On one line, and cut where there is no room. */
  const line = (parent: Element, tag: string, text: string, at: Column, style: Style, how: How = {}) => {
    styled(style);
    tagged(
      parent,
      tag,
      text,
      (shown) => {
        styled(style);
        const cut = fitting(doc, shown, at.width);
        doc.text(cut, at.x + (style.align === 'right' ? at.width - doc.widthOfString(cut) : 0), y, {
          lineBreak: false,
        });
      },
      { ...how, ...(doc.widthOfString(text) > at.width ? { actual: text } : {}) },
    );
  };
  const table = (columns: Column[], rows: string[][]) => {
    const its = doc.struct('Table');
    root.add(its);
    const row = (cells: string[], header: boolean) => {
      const tr = doc.struct('TR');
      its.add(tr);
      for (const [i, column] of columns.entries()) {
        const style: Style = header ? { size: 8.5, color: GREY } : { size: 9.5, bold: i === 0 };
        const how: How = header ? { scope: 'Column' } : i === 0 ? { scope: 'Row' } : {};
        const at = { ...column, x: LEFT + column.x };
        line(
          tr,
          header || i === 0 ? 'TH' : 'TD',
          cells[i] ?? '',
          at,
          { ...style, align: column.number ? 'right' : 'left' },
          how,
        );
      }
      tr.end();
      y += header ? 14 : 15;
      drawn(() => rule(y - 1.5));
      y += 2;
    };
    const titles = columns.map((c) => c.title);
    row(titles, true);
    for (const cells of rows) {
      room(17);
      row(cells, false);
    }
    its.end();
    y += 12;
  };
  const rule = (at: number) =>
    doc
      .moveTo(LEFT, at)
      .lineTo(LEFT + width, at)
      .lineWidth(0.5)
      .strokeColor(LINE)
      .stroke();

  paragraph(data.workspace, { size: 10.5, color: GREY }, { after: 4 });
  paragraph(words.title, { size: 21, bold: true }, { tag: 'H1', after: 2 });
  paragraph(
    `${question.name}. Made on ${dayName(data.made)}.${data.changed ? ` Changed on ${dayName(data.changed)}, because a record in it was erased.` : ''}`,
    { size: 9.5, color: GREY },
    { after: 14 },
  );

  const list = doc.struct('L');
  root.add(list);
  for (const sentence of words.summary) {
    drawn(() => doc.rect(LEFT, y + 5, 3, 3).fill(BLUE));
    const item = doc.struct('LI');
    list.add(item);
    paragraph(sentence, { size: 11 }, { tag: 'LBody', parent: item, x: LEFT + 12, after: 4 });
    item.end();
  }
  list.end();
  y += 8;

  const boxes = (items: { name: string; value: string; note: string }[]) => {
    const each = (width - 8 * (items.length - 1)) / items.length;
    const from = y;
    for (const [i, { name, value, note }] of items.entries()) {
      const at = { title: '', x: LEFT + i * (each + 8) + 9, width: each - 16 };
      drawn(() => doc.rect(at.x - 9, from, each, 60).fill(PALE));
      const group = doc.struct('Div');
      root.add(group);
      y = from + 8;
      line(group, 'P', name, at, { size: 8.5, color: GREY });
      y = from + 20;
      line(group, 'P', value, at, { size: 16, bold: true });
      y = from + 43;
      line(group, 'P', note, at, { size: 8, color: GREY });
      group.end();
    }
    y = from + 80;
  };
  boxes(words.figures);

  const { forecast } = data;
  if (words.forecast && forecast) {
    const { title, about, range, rows, either } = words.forecast;
    heading(title);
    const { low } = scaleOf(forecast.months);
    const scale =
      low > 0 && !either ? ` The scale starts at ${short(low, 4)}, so a change looks larger than it is.` : '';
    paragraph(`${about} ${range}${scale}`, { size: 9, color: GREY }, { after: 8 });
    if (either) boxes(either);
    else {
      // Lower where the summary is longer, so that the page still holds the table beneath it
      const height = data.untested.length > 0 ? 100 : 140;
      const options: How = {
        alt: `A chart of the monthly revenue to expect. ${rows.map(([when, much, likely]) => `${when}: ${much}${likely && `, likely ${likely}`}.`).join(' ')}`,
        bbox: [LEFT, y, LEFT + width, y + height + 20],
      };
      root.add(doc.struct('Figure', options as object, () => chart(doc, forecast, { x: LEFT, y, width, height })));
      y += height + 32;
    }
  }

  heading('How the month went', 60 + words.month.length * 17);
  table(
    [
      { title: 'What', x: 0, width: 230 },
      { title: 'Start', x: 240, width: 80, number: true },
      { title: 'End', x: 330, width: 80, number: true },
      { title: 'Change', x: 420, width: 79, number: true },
    ],
    words.month,
  );

  doc.addPage();
  y = TOP;
  // A name in letters that the font lacks says nothing on paper, and the ID does
  const who = ({ id, name }: { id: string; name: string | null }) =>
    name !== null && [...name].every((c) => has(doc, c)) ? name : id;
  const money = (amount: number | null) => (amount === null ? 'Not known' : pounds(amount));
  heading(words.top.title);
  paragraph(words.top.about, { size: 9, color: GREY }, { after: 8 });
  type Cell<R> = Column & { money?: true; cell: (r: R) => string };
  /** Without the columns of money where nobody knows any, because “Not known” in every row says nothing. */
  const listed = <R>(columns: Cell<R>[], known: boolean, rows: R[]) => {
    const shown = columns.filter((c) => known || !c.money);
    table(
      shown,
      rows.map((r) => shown.map((c) => c.cell(r))),
    );
  };
  listed<ReportData['top'][number]>(
    [
      { title: capital(question.noun), x: 0, width: 185, cell: who },
      { title: 'Account manager', x: 192, width: 105, cell: (r) => r.owner ?? 'No account manager' },
      { title: 'Pays a month', x: 300, width: 62, number: true, money: true, cell: (r) => money(r.money) },
      { title: 'Chance', x: 368, width: 50, number: true, cell: (r) => chanceOf(r.chance, data.bands) },
      { title: 'Value at risk', x: 424, width: 75, number: true, money: true, cell: (r) => money(r.value) },
    ],
    data.run.value !== null,
    data.top,
  );
  heading(`${capital(question.nouns)} that ${question.past}`);
  paragraph(words.left, { size: 9, color: GREY }, { after: data.left.length === 0 ? 14 : 8 });
  if (data.left.length > 0)
    listed<ReportData['left'][number]>(
      [
        { title: capital(question.noun), x: 0, width: 185, cell: who },
        { title: 'Day', x: 192, width: 100, cell: (r) => dayName(r.day) },
        { title: 'Paid a month', x: 300, width: 62, number: true, money: true, cell: (r) => money(r.money) },
        {
          ...{ title: 'Chance given', x: 368, width: 60, number: true },
          cell: (r) => (r.chance === null ? 'Not scored' : chanceOf(r.chance, data.bands)),
        },
        {
          title: 'Risk',
          x: 434,
          width: 65,
          number: true,
          cell: (r) => (r.band === null ? 'Not scored' : capital(r.band)),
        },
      ],
      data.left.some((r) => r.money !== null),
      data.left,
    );
  for (const { title, text } of words.notes) {
    heading(title);
    paragraph(text, {}, { after: 12 });
  }
  root.end();

  const { count } = doc.bufferedPageRange();
  for (let page = 0; page < count; page++) {
    doc.switchToPage(page);
    doc.markContent('Artifact', { type: 'Pagination' });
    styled({ size: 8, color: GREY });
    doc.text(`${reportName(of.number)}  ·  Fingerprint ${of.fingerprint.slice(0, 16)}`, LEFT, 806, {
      lineBreak: false,
    });
    const place = `Page ${page + 1} of ${count}`;
    doc.text(place, LEFT + width - doc.widthOfString(place), 806, { lineBreak: false });
    doc.endMarkedContent();
  }
  doc.end();
  await ended;
  return Buffer.concat(parts);
}

/** The font is one that knows its letters, and only the types do not say so. */
function has(doc: PDFKit.PDFDocument, letter: string): boolean {
  const { font } = (doc as unknown as { _font: { font: { hasGlyphForCodePoint(point: number): boolean } } })._font;
  return font.hasGlyphForCodePoint(letter.codePointAt(0) ?? 0);
}

/** As much of it as there is room for. By halves, because the library remembers every text that it has ever measured. */
function fitting(doc: PDFKit.PDFDocument, text: string, width: number): string {
  if (doc.widthOfString(text) <= width) return text;
  const letters = [...text].slice(0, 200);
  const first = (n: number) => `${letters.slice(0, n).join('').trimEnd()}…`;
  let [fits, not] = [1, letters.length + 1];
  while (not - fits > 1) {
    const middle = (fits + not) >> 1;
    if (doc.widthOfString(first(middle)) <= width) fits = middle;
    else not = middle;
  }
  return first(fits);
}

type Forecast = NonNullable<ReportData['forecast']>;
type Months = Forecast['months'];
const STEPS = [1, 2, 2.5, 5, 10];
/** It begins near the lowest amount, because amounts are often within a few per cent of each other. */
function scaleOf(months: Months) {
  const [least, most] = [Math.min(...months.map((m) => m.low)), Math.max(...months.map((m) => m.high))];
  const spread = Math.max(most - least, most * 0.02, 1);
  const ten = 10 ** Math.floor(Math.log10(spread / 4));
  const step = ten * (STEPS.find((s) => s * ten * 5 >= spread) ?? 10);
  return { low: Math.max(0, Math.floor(least / step) * step), high: Math.ceil(most / step) * step || step, step };
}

/** What to expect as a line, with the likely range around it. */
function chart(
  doc: PDFKit.PDFDocument,
  { day, months }: Forecast,
  at: { x: number; y: number; width: number; height: number },
) {
  const { height } = at;
  const [x0, x1] = [at.x + 46, at.x + at.width - 4];
  const { low, high, step } = scaleOf(months);
  const X = (i: number) => x0 + (i / (months.length - 1)) * (x1 - x0);
  const Y = (amount: number) => at.y + height - ((amount - low) / (high - low)) * height;
  doc.font('regular').fontSize(8);
  for (let amount = low; amount <= high + step / 2; amount += step) {
    doc.moveTo(x0, Y(amount)).lineTo(x1, Y(amount)).lineWidth(0.5).strokeColor(LINE).stroke();
    const label = short(amount, 4);
    doc.fillColor(GREY).text(label, x0 - 6 - doc.widthOfString(label), Y(amount) - 5, { lineBreak: false });
  }
  const edge = [...months.map((m, i) => [X(i), Y(m.high)]), ...months.map((m, i) => [X(i), Y(m.low)]).reverse()];
  doc.polygon(...(edge as [number, number][])).fill(SKY);
  for (const [i, { expected }] of months.entries())
    i === 0 ? doc.moveTo(X(i), Y(expected)) : doc.lineTo(X(i), Y(expected));
  doc.lineWidth(2).strokeColor(BLUE).stroke();
  for (const i of months.keys()) {
    const label = i === 0 ? shortDay(day) : `${i * 30} days`;
    const back = i === months.length - 1 ? 1 : i === 0 ? 0 : 0.5;
    doc.fillColor(GREY).text(label, X(i) - back * doc.widthOfString(label), at.y + height + 6, { lineBreak: false });
  }
  const end = months.at(-1)?.expected ?? 0;
  doc.font('bold').fontSize(9).fillColor(INK);
  const label = short(end, 4);
  doc.text(label, x1 - doc.widthOfString(label), Y(end) - 15, { lineBreak: false });
}
