/** Harbour IT Support's own database, for somebody to connect to while trying ChurnGrid. A week can pass in it. */
import { type Cell, type SampleTable, sampleFirm } from './sample.ts';
import type { TheirDatabase } from './theirs.ts';

const FIRST = new Date('2026-11-27');
/** The sample goes no further than this. */
const LAST = new Date('2027-01-29');
const tables = `
create table clients (id text primary key, company_name text not null, accounts_ref text, sector text, town text,
  contact_name text, contact_email text, account_manager text, manager_since date, plan text, people integer,
  monthly_fee numeric(10,2), client_since date, payment_method text, status text, leaving_date date, leaving_reason text,
  updated_at timestamptz not null);
create table invoices (invoice_no text primary key, client_id text not null references clients, invoice_date date not null,
  due_date date, description text, net numeric(10,2), vat numeric(10,2), status text, paid_on date,
  updated_at timestamptz not null);
create table tickets (ticket_no integer primary key, client_id text references clients, opened_at timestamptz not null,
  subject text, category text, priority text, handled_by text, first_reply_minutes integer, status text,
  closed_at timestamptz, reopened boolean, rating smallint, updated_at timestamptz not null);`;

const iso = (v: Cell | undefined) => {
  const [day, month, year] = String(v ?? '').split('/');
  return year ? `${year}-${month}-${day}` : null;
};
const number = (v: Cell | undefined) => Number(String(v).replaceAll(/[£,]/g, ''));
const text = (v: Cell | undefined) => String(v ?? '').trim() || null;
const utc = (v: Cell | undefined) => (v ? `${String(v).replace(' ', 'T')}Z` : null);
const records = ({ head, rows }: SampleTable) =>
  rows.map(
    (row) =>
      (title: string): Cell | undefined =>
        row[head.indexOf(title)],
  );
const newest = (...dates: (string | null)[]) => dates.reduce((a, b) => (b && (!a || b > a) ? b : a));

/** The same records as in the files, tidied up as a database keeps them. */
function contents(on: Date) {
  const { crm, invoices, tickets } = sampleFirm(on).tables;
  const known = records(crm).filter((r) => !/duplicate|^ZZ/.test(String(r('Company Name'))));
  const byAccount = new Map(known.map((r) => [r('Accounts Ref'), r('Client ID')]));
  const at = `${on.toISOString().slice(0, 10)}T18:00:00Z`;
  return {
    clients: known.map((r) => ({
      id: r('Client ID'),
      company_name: r('Company Name'),
      accounts_ref: r('Accounts Ref'),
      sector: text(r('Sector')),
      town: text(r('Town')),
      contact_name: r('Main Contact'),
      contact_email: text(r('Contact Email')),
      account_manager: r('Account Manager'),
      manager_since: iso(r('Manager Since')),
      plan: r('Plan'),
      people: r('People Covered'),
      monthly_fee: number(r('Monthly Fee')),
      client_since: iso(r('Client Since')),
      payment_method: r('Payment Method'),
      status: r('Leaving Date') ? (/^(LEFT|Left|Cancelled)$/.test(String(r('Status'))) ? 'left' : 'notice') : 'active',
      leaving_date: iso(r('Leaving Date')),
      leaving_reason: text(r('Leaving Reason')),
      updated_at: at,
    })),
    invoices: records(invoices).map((r) => ({
      invoice_no: r('Invoice No'),
      client_id: byAccount.get(r('Account')),
      invoice_date: iso(r('Invoice Date')),
      due_date: iso(r('Due Date')),
      description: r('Description'),
      net: number(r('Net')),
      vat: number(r('VAT')),
      status: String(r('Status')).toLowerCase(),
      paid_on: iso(r('Paid On')),
      updated_at: at,
    })),
    tickets: records(tickets).map((r) => ({
      ticket_no: r('Ticket'),
      client_id: text(r('Client ID')),
      opened_at: utc(r('Opened')),
      subject: r('Subject'),
      category: text(r('Category')),
      priority: r('Priority'),
      handled_by: r('Handled By'),
      first_reply_minutes: r('First Reply (minutes)') || null,
      status: String(r('Status')).toLowerCase(),
      closed_at: utc(r('Closed')),
      reopened: r('Reopened') === 'Yes',
      rating: r('Rating') || null,
      updated_at: newest(utc(r('Opened')), utc(r('Closed'))),
    })),
  };
}

export async function sampleDatabase(db: TheirDatabase) {
  let on = FIRST;
  /** Puts in what is new and changes what is different, and nothing else, as a firm's own programs would. */
  const move = (to: Date) =>
    db.run((sql) =>
      sql.begin(async (tx) => {
        for (const [name, rows] of Object.entries(contents(to))) {
          await tx.unsafe(`create temp table fresh (like ${name}) on commit drop`);
          for (let from = 0; from < rows.length; from += 4000)
            await tx.unsafe(`insert into fresh select * from json_populate_recordset(null::${name}, $1::text::json)`, [
              JSON.stringify(rows.slice(from, from + 4000)),
            ]);
          const columns = Object.keys(rows[0] ?? {});
          const [key = ''] = columns;
          const kept = columns.filter((c) => c !== 'updated_at');
          const list = (of: string) => kept.map((c) => `${of}.${c}`).join(', ');
          await tx.unsafe(`insert into ${name} as old select * from fresh on conflict (${key}) do update
            set ${columns.map((c) => `${c} = excluded.${c}`).join(', ')}
            where (${list('old')}) is distinct from (${list('excluded')})`);
          await tx.unsafe('drop table fresh');
        }
        on = to;
      }),
    );
  await db.run((sql) => sql.unsafe(tables));
  await move(on);
  await db.run((sql) => sql.unsafe(`analyze; grant select on clients, invoices, tickets to ${db.user}`));
  const renamed = () =>
    db.run(async (sql) => {
      const found = await sql`select 1 from information_schema.columns
        where table_name = 'clients' and column_name = 'fee_per_month'`;
      return found.length > 0;
    });
  return {
    today: () => on,
    renamed,
    /** False when there is no more to tell. */
    async week() {
      const to = new Date(on.getTime() + 7 * 86_400_000);
      if (to > LAST) return false;
      const was = await renamed();
      if (was) await this.rename();
      await move(to);
      if (was) await this.rename();
      return true;
    },
    /** Changes the name of one column, or changes it back. */
    rename: async () => {
      const [from, to] = (await renamed()) ? ['fee_per_month', 'monthly_fee'] : ['monthly_fee', 'fee_per_month'];
      await db.run((sql) => sql.unsafe(`alter table clients rename ${from} to ${to}`));
    },
  };
}
