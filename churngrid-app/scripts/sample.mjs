// Writes the records of a made-up firm into sample-data/, to upload one after another. See docs/TRYING.md.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sampleFirm } from '../packages/testing/src/sample.ts';
import { makeWorkbook } from '../packages/testing/src/workbook.ts';

const folder = resolve(import.meta.dirname, '..', 'sample-data');
const write = (place, name, content) => {
  mkdirSync(join(folder, place), { recursive: true });
  writeFileSync(join(folder, place, name), content);
};
const lines = ({ head, rows }, between = ',') => {
  const value = (v) => {
    const text = String(v ?? '');
    return text.includes(between) || /["\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return `${[head, ...rows].map((r) => r.map(value).join(between)).join('\r\n')}\r\n`;
};
// Excel starts a file with this mark when it is told to save as UTF-8
const MARK = '\uFEFF';
const written = (day) => new Date(day).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' });

/** Everything the firm's systems would export at the end of one day. */
function exported(place, day) {
  const { tables, truth } = sampleFirm(new Date(day));
  write(place, 'clients.csv', MARK + lines(tables.crm));
  write(place, 'invoices.csv', lines(tables.invoices));
  write(place, 'support-tickets.csv', lines(tables.tickets));
  // Somebody pressed Tab in the middle of a comment, so that one line has a value too many
  write(
    place,
    'satisfaction-survey.tsv',
    lines(tables.survey, '\t').replace('Good people, a bit slow lately', 'Good people\ta bit slow lately'),
  );
  write(
    place,
    'contracts.xlsx',
    makeWorkbook([
      {
        name: 'Contracts',
        rows: [
          ['Harbour IT Support, register of contracts'],
          [`Printed on ${written(day)}`],
          [],
          tables.contracts.head,
          ...tables.contracts.rows,
        ],
      },
      {
        name: 'Price list',
        rows: [
          ['Plan', 'Each person a month', 'Phone support', 'Visits'],
          ['Essential', 29, 'Weekdays 9 to 5', 'Charged'],
          ['Managed', 46, 'Weekdays 8 to 6', 'Two a year'],
          ['Managed Plus', 67, 'Every day', 'Included'],
        ],
      },
      { name: 'Workings', hidden: true, rows: [['Do not send'], ['Margin', 0.38]] },
    ]),
  );
  return { tables, truth };
}

exported('1 First export, 27 November 2026', '2026-11-27');
const { tables, truth } = exported('2 Newer export, 24 December 2026', '2026-12-24');
const wrong = '3 Files with something wrong';
const { head, rows } = tables.crm;
write(
  wrong,
  'clients, a column renamed.csv',
  MARK + lines({ head: head.map((h) => (h === 'Monthly Fee' ? 'Fee per Month' : h)), rows }),
);
write(wrong, 'clients, cut off.csv', `${lines({ head, rows: rows.slice(0, 200) })}HB-1300,"Larkhill Ho`);
// How every workbook from before 2007 begins, and every one with a password
write(wrong, 'clients, with a password.xlsx', Buffer.from('d0cf11e0a1b11ae1'.padEnd(4096, '0'), 'hex'));

const counts = Object.values(tables).map((t) => `${t.name} ${t.rows.length.toLocaleString('en-GB')}`);
console.log(
  `Written to ${folder}\n${counts.join(', ')} rows. ${truth.here} clients are here and ${truth.left} have left.`,
);
