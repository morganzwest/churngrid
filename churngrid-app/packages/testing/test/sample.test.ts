/** The made-up firm: the same every time, true to itself, and with nobody real in it. */
import { describe, expect, it } from 'vitest';
import { type Cell, type SampleTable, sampleFirm } from '../src/sample.ts';

const early = sampleFirm(new Date('2026-11-27'));
const late = sampleFirm(new Date('2026-12-24'));
const column = ({ head, rows }: SampleTable, title: string): Cell[] => {
  const at = head.indexOf(title);
  if (at < 0) throw new Error(`There is no ${title}`);
  return rows.map((r) => r[at] ?? null);
};
const day = (v: Cell) => String(v).split('/').reverse().join('-');

describe('the sample', () => {
  it('is a firm of a believable size', () => {
    const { clients, here, left } = early.truth;
    expect(clients).toBe(here + left);
    expect(here).toBeGreaterThan(400);
    // Enough of them to learn from, and still about one in eight a year
    expect(left).toBeGreaterThan(120);
    expect(left).toBeLessThan(200);
    expect(early.tables.tickets.rows.length).toBeGreaterThan(40_000);
  });

  it('only grows: a later export never takes anything back', () => {
    for (const name of ['invoices', 'tickets', 'contracts', 'survey'] as const) {
      const [before, after] = [early.tables[name], late.tables[name]];
      const key = (rows: Cell[][]) => rows.map((r) => `${r[0]} ${r[1]}`);
      const now = new Set(key(after.rows));
      expect(key(before.rows).filter((k) => !now.has(k))).toEqual([]);
    }
  });

  it('says nothing about the days after the export', () => {
    const { invoices, tickets, crm } = early.tables;
    const days = [
      ...['Invoice Date', 'Paid On'].flatMap((t) => column(invoices, t)),
      ...column(crm, 'Client Since'),
    ].map(day);
    const moments = ['Opened', 'Closed'].flatMap((t) => column(tickets, t)).map((v) => String(v).slice(0, 10));
    expect([...days, ...moments].filter((d) => d > '2026-11-27')).toEqual([]);
  });

  it('belongs together: every record is about a client in the list', () => {
    const { crm, invoices, tickets, contracts } = early.tables;
    const ids = new Set(column(crm, 'Client ID'));
    const accounts = new Set(column(crm, 'Accounts Ref'));
    expect(column(invoices, 'Account').filter((a) => !accounts.has(a))).toEqual([]);
    expect(
      [...column(tickets, 'Client ID'), ...column(contracts, 'Client ID')].filter((i) => i && !ids.has(i)),
    ).toEqual([]);
  });

  it('has nobody real in it', () => {
    const { crm } = early.tables;
    const filled = (title: string) => column(crm, title).filter(Boolean).map(String);
    expect(filled('Contact Email').filter((e) => !/^[a-z.]+@[a-z]+\.example$/.test(e))).toEqual([]);
    // The numbers that Ofcom keeps for television and radio
    expect(filled('Contact Phone').filter((p) => !/^(07700 900|01632 960)\d{3}$/.test(p))).toEqual([]);
  });
});
