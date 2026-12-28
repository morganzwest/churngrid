import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeWorkbook, type Sheet } from '@churngrid/testing/workbook';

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

/** A small workbook with a sheet for each table. */
export const workbook = (name: string, sheets: Record<string, Sheet['rows']>) =>
  write(name, makeWorkbook(Object.entries(sheets).map(([title, rows]) => ({ name: title, rows }))));
