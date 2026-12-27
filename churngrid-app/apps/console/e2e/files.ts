import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';

/** Made-up files, written to a folder of their own because a browser remembers when a file was last changed. */
const folder = mkdtempSync(join(tmpdir(), 'churngrid-files-'));
const write = (name: string, bytes: string | Buffer) => {
  const path = join(folder, name);
  writeFileSync(path, bytes);
  return path;
};

const PEOPLE = [
  'Aldermere Dental',
  'Brightwick Legal',
  'Corrin Vets',
  'Dunmore Print',
  'Eastlow Care',
  'Fernhill Homes',
];
export const clientRows = (count = 60) =>
  Array.from({ length: count }, (_, i) => [
    `C-${1000 + i}`,
    `${PEOPLE[i % PEOPLE.length]} ${i}`,
    `office${i}@client${i}.example`,
    `${1 + (i % 12)}/${1 + (i % 12)}/2024`,
    i % 9 === 0 ? '' : String(120 + i * 7),
    i % 4 ? 'yes' : 'no',
  ]);
const HEAD = ['client_id', 'client_name', 'email', 'joined_on', 'monthly_fee', 'active'];
export const clients = (name = 'clients.csv', head = HEAD, rows = clientRows()) =>
  write(name, [head, ...rows].map((r) => r.join(',')).join('\n'));
export const renamedColumn = () =>
  clients(
    'clients-june.csv',
    HEAD.map((h) => (h === 'monthly_fee' ? 'fee_per_month' : h)),
  );
export const broken = () =>
  write('export-broken.csv', 'client_id,client_name\nC-1,"Aldermere Dental\nC-2,Brightwick Legal\n');
/** More than two pieces of 8 MB. */
export const large = (name: string) =>
  write(name, `client_id,note\n${Array.from({ length: 180_000 }, (_, i) => `C-${i},${'x'.repeat(90)}\n`).join('')}`);

/** A small workbook with a sheet for each table, not compressed. */
export function workbook(name: string, sheets: Record<string, (string | number)[][]>): string {
  const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`;
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packages = 'http://schemas.openxmlformats.org/package/2006';
  const names = Object.keys(sheets);
  const cell = (v: string | number) =>
    typeof v === 'number' ? `<c><v>${v}</v></c>` : `<c t="inlineStr"><is><t>${v}</t></is></c>`;
  const files: Record<string, string> = {
    '[Content_Types].xml': xml(
      `<Types xmlns="${packages}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    ),
    '_rels/.rels': xml(
      `<Relationships xmlns="${packages}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    'xl/workbook.xml': xml(
      `<workbook xmlns="${main}" xmlns:r="${office}"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': xml(
      `<Relationships xmlns="${packages}/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${office}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
    ),
    ...Object.fromEntries(
      Object.values(sheets).map((rows, i) => [
        `xl/worksheets/sheet${i + 1}.xml`,
        xml(
          `<worksheet xmlns="${main}"><sheetData>${rows.map((r) => `<row>${r.map(cell).join('')}</row>`).join('')}</sheetData></worksheet>`,
        ),
      ]),
    ),
  };
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [path, text] of Object.entries(files)) {
    const [title, body] = [Buffer.from(path), Buffer.from(text)];
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0);
    about.writeUInt32LE(crc32(body), 10);
    about.writeUInt32LE(body.length, 14);
    about.writeUInt32LE(body.length, 18);
    about.writeUInt16LE(title.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), about, title, body]);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    list.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00'), about, place, title]));
    parts.push(local);
    at += local.length;
  }
  const end = Buffer.alloc(18);
  end.writeUInt16LE(list.length, 4);
  end.writeUInt16LE(list.length, 6);
  end.writeUInt32LE(Buffer.concat(list).length, 8);
  end.writeUInt32LE(at, 12);
  return write(name, Buffer.concat([...parts, ...list, Buffer.from('PK\x05\x06'), end]));
}
