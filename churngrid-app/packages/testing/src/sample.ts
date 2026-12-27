/**
 * Harbour IT Support, a made-up firm with about 450 clients and three years of records, to try ChurnGrid with.
 *
 * Each client is simulated month by month. What makes them leave happens to them first, and only then shows in the
 * tickets, invoices and surveys, the way it does in real life. The files are what the firm's own systems would export
 * on a given day, with the usual untidiness. The same day always gives the same files.
 *
 * Every company and person is invented. Emails end in `.example`, and the telephone numbers are the ones Ofcom keeps
 * for drama, so nothing leads to anybody.
 */
const DAY = 86_400_000;
export type Cell = string | number | boolean | Date | null;
export interface SampleTable {
  name: string;
  head: string[];
  rows: Cell[][];
}

/** Chances that depend only on the words given, so that one client never moves another. */
function luck(words: string) {
  let state = 2166136261;
  for (const c of words) state = Math.imul(state ^ c.charCodeAt(0), 16777619);
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (from: number, to: number) => from + next() * (to - from);
  return {
    next,
    between,
    whole: (from: number, to: number) => Math.floor(between(from, to + 1)),
    chance: (of: number) => next() < of,
    pick: <T>(from: readonly T[]) => from[Math.floor(next() * from.length)] as T,
    normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()),
    /** How many times something happens that happens `mean` times on average. */
    count(mean: number) {
      let n = 0;
      for (let left = Math.exp(-Math.min(mean, 500)) || 1e-200, at = next(); at > left; at *= next()) n++;
      return n;
    },
  };
}
type Luck = ReturnType<typeof luck>;

const date = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day));
const add = (d: Date, days: number) => new Date(d.getTime() + days * DAY);
const monthsOn = (d: Date, n: number) => {
  const last = date(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0).getUTCDate();
  return date(d.getUTCFullYear(), d.getUTCMonth() + n, Math.min(d.getUTCDate(), last));
};
const FIRST = date(2024, 0, 1);
/** Long enough for every date the files are made for. */
const MONTHS = 38;

const WORDS =
  'Aldermere Ashgrove Barrowmere Beckford Birchwick Blackthorn Bramblewood Brightwick Calderstone Castlemoor Cedarholt Clearwell Copperfold Corrin Cranmore Dellbrook Dunmore Eastlow Elmstead Fairhollow Fallowfield Fernhill Foxholt Glenbury Greenhythe Harrowdene Hartsmere Hawkridge Hazelbourne Heronsgate Hollowell Inglemoor Kestrelford Kingsmarsh Larkhill Lindenfold Longmere Lowfield Maplecross Marlowood Merrivale Millbeck Netherby Northwick Oakhanger Oldbarn Orchardleigh Otterbourne Pebblecombe Pinehurst Quarryside Ravensholt Redcliffe Riverstone Rookwood Rosedene Saltmarsh Sandalwood Shorewell Silverdale Southmere Springhollow Stonebridge Summerleigh Tidewell Thornbury Underhill Valebrook Wavecrest Westerley Whitestone Willowmere Windmoor Woodcroft Wrenfield Yewtree'.split(
    ' ',
  );
/** What a company of each kind calls itself, how many people it has, and how the CRM's users have written it. */
const SECTORS = [
  { name: 'Legal', ends: ['Solicitors', 'Law', 'Legal'], size: 16, also: ['legal', 'Solicitors'] },
  { name: 'Accountancy', ends: ['Accountants', 'Tax & Accounts', 'Bookkeeping'], size: 12, also: ['Accounting'] },
  {
    name: 'Healthcare',
    ends: ['Dental Care', 'Physio', 'Vets', 'Opticians'],
    size: 11,
    also: ['Health', 'healthcare'],
  },
  { name: 'Care', ends: ['Care Homes', 'Home Care'], size: 24, also: ['Social care'] },
  {
    name: 'Construction',
    ends: ['Builders', 'Construction', 'Roofing'],
    size: 15,
    also: ['construction ', 'Building'],
  },
  { name: 'Manufacturing', ends: ['Engineering', 'Fabrications', 'Joinery'], size: 28, also: ['Manufacture'] },
  { name: 'Property', ends: ['Lettings', 'Estates', 'Surveyors'], size: 12, also: ['Estate agents'] },
  { name: 'Charity', ends: ['Trust', 'Foundation', 'Community Hub'], size: 13, also: ['Not for profit'] },
  { name: 'Education', ends: ['Nursery', 'Training', 'Tutors'], size: 18, also: [] },
  { name: 'Hospitality', ends: ['Hotel', 'Kitchens', 'Brewery'], size: 10, also: ['Leisure'] },
  { name: 'Logistics', ends: ['Freight', 'Couriers', 'Storage'], size: 20, also: ['Transport'] },
  { name: 'Retail', ends: ['Interiors', 'Cycles', 'Garden Centre', 'Books'], size: 9, also: ['retail'] },
];
const TOWNS = [
  ['Portsmouth', 'PO1'],
  ['Southsea', 'PO5'],
  ['Fareham', 'PO16'],
  ['Gosport', 'PO12'],
  ['Havant', 'PO9'],
  ['Chichester', 'PO19'],
  ['Southampton', 'SO14'],
  ['Eastleigh', 'SO50'],
  ['Winchester', 'SO23'],
  ['Petersfield', 'GU32'],
  ['Bognor Regis', 'PO21'],
  ['Worthing', 'BN11'],
] as const;
const FORENAMES =
  'Aisha Amelia Anil Beth Carlos Chloe Daniel Deborah Dev Elena Emeka Farah Gareth Grace Hannah Ibrahim Imogen Jack Jasmine Joanna Kofi Laura Leon Lucia Marcus Megan Mei Nadia Nathan Olivia Patrick Paula Rhys Rosa Samir Sian Tariq Theo Victoria Wojtek'.split(
    ' ',
  );
const SURNAMES =
  'Abbott Ahmed Bailey Barton Bello Chandra Coleman Cooper Dawson Doherty Evans Farrell Fletcher Gill Hughes Hussain Iqbal Jennings Kaur Kowalski Lambert Lowe Marsh Mehta Morris Nowak Okafor Osei Parsons Patel Quinn Reeves Rossi Shah Sharpe Stokes Thorne Turner Vaughan Walsh'.split(
    ' ',
  );
/** One of the five leaves the firm on 13 June 2025, and the others take over those clients. */
export const MANAGERS = ['Priya Nair', 'Tom Ashdown', 'Lena Fischer', 'Owen Carter', 'Callum Reid'] as const;
const GONE_ON = date(2025, 5, 13);
const AGENTS = ['Sam Doyle', 'Ravi Menon', 'Zoe Hart', 'Ben Okoro', 'Kasia Zielinska', 'Luke Trent', 'Holly Marsh'];
/** For each person, a month. */
const PLANS = { Essential: 29, Managed: 46, 'Managed Plus': 67 } as const;
type Plan = keyof typeof PLANS;
/** Every April. The second is the one that people noticed. */
const RISES: Record<number, number> = { 2024: 1.03, 2025: 1.085, 2026: 1.035 };

interface Ticket {
  at: Date;
  subject: string;
  category: string;
  priority: string;
  agent: string;
  by: string;
  answeredAfter: number;
  solvedAt: Date;
  reopened: boolean;
  score: number | null;
}
interface Invoice {
  at: Date;
  what: string;
  net: number;
  paidAt: Date;
}
interface Contract {
  signed: Date;
  start: Date;
  end: Date | null;
  term: number;
  plan: Plan;
  seats: number;
  each: number;
}
/** What was going on with a client in one month. Nobody at the firm sees this: it is what a model has to find. */
interface Month {
  start: Date;
  seats: number;
  fee: number;
  manager: string;
}
export type Cause = 'service' | 'money' | 'handover' | 'drifting' | 'price' | 'nothing' | 'closed';
interface Client {
  id: string;
  account: string;
  name: string;
  sector: (typeof SECTORS)[number];
  town: (typeof TOWNS)[number];
  contact: string;
  phone: string;
  since: Date;
  plan: Plan;
  pays: string;
  found: string;
  managerSince: Date;
  months: Month[];
  tickets: Ticket[];
  invoices: Invoice[];
  contracts: Contract[];
  survey: { at: Date; score: number; words: string }[];
  /** The day they said so, the day they went, and why. */
  notice: Date | null;
  left: Date | null;
  cause: Cause | null;
}

const PROBLEMS: Record<string, string[]> = {
  Email: [
    'Emails stuck in the outbox',
    'Cannot add the shared mailbox',
    'Suspicious email received',
    'Mailbox is full',
  ],
  Printing: ['Printer offline in the main office', 'Scans not arriving by email', 'Printing in the wrong colour'],
  'Accounts and access': ['Password reset', 'New starter on Monday', 'Leaver, please close the account', 'Locked out'],
  Network: ['Wi-Fi drops in the meeting room', 'Very slow internet since this morning', 'VPN will not connect'],
  Hardware: ['Laptop will not start', 'Screen flickering', 'Replacement keyboard please', 'Laptop very hot and slow'],
  Software: ['Accounts package shows an error', 'Teams has no sound', 'Update keeps failing', 'File will not open'],
  Server: ['Shared drive missing', 'Backup failed overnight', 'Server has run out of space'],
};
const BAD = ['STILL not fixed: ', 'Second time this week: ', 'Urgent, nobody can work: ', 'Chasing: '];

function workingTime(r: Luck, start: Date): Date {
  let day = add(start, r.whole(0, 27));
  // Few tickets arrive at a weekend
  for (let n = 0; n < 2 && [0, 6].includes(day.getUTCDay()) && r.chance(0.9); n++) day = add(day, 1);
  const minutes = 8 * 60 + Math.min(1, Math.max(0, 0.38 + r.normal() * 0.22)) * 620;
  return new Date(day.getTime() + Math.round(minutes) * 60_000);
}

function live(n: number, account: string, name: string, sector: Client['sector'], since: Date): Client {
  const r = luck(`client ${n}`);
  const size = Math.max(3, Math.round(sector.size * Math.exp(r.normal() * 0.65)));
  const plan: Plan =
    size < 8
      ? r.pick(['Essential', 'Essential', 'Managed'])
      : r.pick(['Essential', 'Managed', 'Managed', 'Managed Plus']);
  const c: Client = {
    id: `HB-${1000 + n}`,
    account,
    name,
    sector,
    town: r.pick(TOWNS),
    contact: `${r.pick(FORENAMES)} ${r.pick(SURNAMES)}`,
    phone: r.chance(0.4) ? `07700 900${r.whole(100, 999)}` : `01632 960${r.whole(100, 999)}`,
    since,
    plan,
    pays: r.pick(['Direct Debit', 'Direct Debit', 'Direct Debit', 'Bank transfer', 'Bank transfer', 'Card']),
    found: r.pick(['Referral', 'Referral', 'Website', 'Networking event', 'Google', 'Cold call', 'Existing contact']),
    managerSince: since,
    months: [],
    tickets: [],
    invoices: [],
    contracts: [],
    survey: [],
    notice: null,
    left: null,
    cause: null,
  };

  const rolling = r.chance(0.13);
  const term = rolling ? 1 : r.pick([12, 12, 12, 24, 24, 36]);
  let seats = size;
  let each = PLANS[plan] * r.between(0.9, 1.12);
  const sign = (start: Date) => {
    const months = rolling ? 0 : term;
    c.contracts.push({
      signed: add(start, -r.whole(3, 30)),
      start,
      end: rolling ? null : add(monthsOn(start, months), -1),
      term: months,
      plan,
      seats,
      each,
    });
  };
  sign(since);
  let manager = r.pick(MANAGERS) as string;
  const next = r.pick(MANAGERS.slice(0, 4)) as string;
  // Nobody new is given to somebody who is about to go, or has gone
  if (manager === 'Callum Reid' && since > date(2025, 3, 1)) manager = next;

  // How long each kind of trouble still lasts, in months
  // Some were already in the middle of it on the first day
  let service = r.chance(0.1) ? r.whole(1, 5) : 0;
  let money = r.chance(0.08) ? r.whole(1, 8) : 0;
  let drifting = r.chance(0.05) ? r.whole(1, 6) : 0;
  const usual = r.between(0.55, 0.95);
  let mood = service ? usual - 0.35 : usual;
  let handover = 0;
  const talkative = Math.exp(r.normal() * 0.35);

  for (let m = 0; m < MONTHS; m++) {
    const start = monthsOn(FIRST, m);
    const end = add(monthsOn(start, 1), -1);
    if (since > end) continue;
    if (c.left && c.left < start) break;
    const year = start.getUTCFullYear();
    const april = start.getUTCMonth() === 3 && since < add(start, -180);
    if (april) each *= RISES[year] ?? 1;

    // Renewing, for those who are still here when a contract ends
    for (let now = c.contracts.at(-1); now?.end && now.end < start && !c.left; now = c.contracts.at(-1))
      sign(add(now.end, 1));

    if (service > 0) service--;
    else if (r.chance(0.026)) service = r.whole(3, 6);
    if (money > 0) money--;
    else if (r.chance(0.014)) money = r.whole(4, 9);
    if (drifting > 0) drifting--;
    else if (r.chance(0.011)) drifting = r.whole(4, 7);
    if (handover > 0) handover--;
    if (manager === 'Callum Reid' && end >= GONE_ON) {
      manager = next;
      c.managerSince = add(GONE_ON, r.whole(3, 45));
      handover = 6;
    }
    mood += (usual - mood) * 0.2 - (service ? 0.16 : 0) - (handover ? 0.03 : 0) + r.normal() * 0.03;
    mood = Math.min(1, Math.max(0, mood));
    if (r.chance(money ? 0.4 : 0.09))
      seats = Math.max(2, Math.round(seats * (money ? r.between(0.8, 0.97) : r.between(0.93, 1.13))));
    const fee = Math.round(seats * each * 100) / 100;
    c.months.push({ start, seats, fee, manager });

    // Tickets: more and slower while the service is poor, and hardly any from somebody trying out another firm
    const leaving = c.notice !== null && c.notice < start;
    const many = 0.16 * seats * talkative * (service ? 2.1 : 1) * (drifting ? 0.18 : 1) * (leaving ? 0.6 : 1);
    for (let left = r.count(many); left > 0; left--) {
      const at = workingTime(r, start);
      if (at < since || (c.left && at > c.left)) continue;
      const category = r.pick(Object.keys(PROBLEMS));
      const priority = r.pick(service ? ['High', 'High', 'Normal', 'Urgent'] : ['Normal', 'Normal', 'Low', 'High']);
      const wait = Math.exp(r.normal() * 0.7) * (service ? 170 : 42) * (priority === 'Urgent' ? 0.4 : 1);
      const work = Math.exp(r.normal() * 0.9) * (service ? 2300 : 520);
      const again = r.chance(service ? 0.24 : 0.05);
      c.tickets.push({
        at,
        subject: `${service && r.chance(0.3) ? r.pick(BAD) : ''}${r.pick(PROBLEMS[category] ?? [])}`,
        category,
        priority,
        agent: r.pick(AGENTS),
        by: r.chance(0.6) ? c.contact : `${r.pick(FORENAMES)} ${r.pick(SURNAMES)}`,
        answeredAfter: Math.max(2, Math.round(wait)),
        solvedAt: new Date(at.getTime() + Math.round(wait + work) * 60_000 * (again ? 2 : 1)),
        reopened: again,
        score: r.chance(0.17) ? Math.min(5, Math.max(1, Math.round(1.2 + mood * 4 + r.normal() * 0.7))) : null,
      });
    }

    // Invoices: monthly in advance, and now and then something else
    const pay = (at: Date, what: string, net: number) => {
      const strict = c.pays === 'Direct Debit';
      const days = strict && !money ? r.whole(12, 15) : r.whole(14, 36) + (money ? r.whole(12, 52) : 0);
      c.invoices.push({ at, what, net, paidAt: add(at, days) });
    };
    const month = start.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    if (since <= start) pay(start, `${plan} support, ${seats} people, ${month}`, fee);
    if (r.chance(money || leaving ? 0.02 : 0.08))
      pay(
        add(start, r.whole(4, 24)),
        r.pick([
          'Laptop and set-up',
          'Office move, cabling',
          'Microsoft 365 migration',
          'Firewall replacement',
          'Two monitors',
        ]),
        r.whole(3, 60) * 45,
      );

    // The survey goes out in February, May, August and November
    if (start.getUTCMonth() % 3 === 1 && since < start && r.chance(drifting ? 0.1 : 0.34)) {
      const score = Math.min(10, Math.max(0, Math.round(mood * 10 + r.normal() * 1.2)));
      const words = score >= 8 ? GOOD : score >= 6 ? FAIR : POOR;
      c.survey.push({ at: add(start, r.whole(8, 24)), score, words: r.chance(0.45) ? r.pick(words) : '' });
    }

    if (c.notice) continue;
    // Whether they decide to go this month
    const until = c.contracts.at(-1)?.end;
    const ends = until ? (until.getTime() - start.getTime()) / DAY : 0;
    const rise = year === 2025 && [3, 4, 5, 6].includes(start.getUTCMonth()) && since < date(2024, 9, 1);
    const push: [Cause, number][] = [
      ['service', Math.max(0, 0.62 - mood) * 6.2],
      ['money', money ? 1.5 : 0],
      ['handover', handover ? 1.5 : 0],
      ['drifting', drifting ? 2.1 : 0],
      ['price', rise ? 0.8 : 0],
    ];
    const total = push.reduce((sum, [, by]) => sum + by, 0);
    const when = rolling ? 0.5 : ends < 150 ? 1.1 : -1;
    const young = start.getTime() - since.getTime() < 365 * DAY ? 0.4 : 0;
    const chance = 1 / (1 + Math.exp(6 - total - when - young + 0.3 * Math.log(seats / 14)));
    const closed = r.chance(0.0013);
    if (!closed && !r.chance(chance)) continue;
    const [cause, by] = push.toSorted((a, b) => b[1] - a[1])[0] as [Cause, number];
    c.cause = closed ? 'closed' : by > 0.4 ? cause : 'nothing';
    c.notice = add(start, r.whole(0, 26));
    const soonest = add(c.notice, closed ? 14 : rolling ? 30 : 60);
    const last = until && until > soonest && ends < 200 ? until : soonest;
    // Contracts end with a month
    c.left = closed ? last : add(date(last.getUTCFullYear(), last.getUTCMonth() + 1, 1), -1);
  }
  c.tickets.sort((a, b) => a.at.getTime() - b.at.getTime());
  return c;
}
const GOOD = ['Always quick to help', 'Sam sorted it in ten minutes', 'No complaints at all', 'Friendly and clear'];
const FAIR = ['Fine most of the time', 'Good people, a bit slow lately', 'OK', 'Would like a regular call'];
const POOR = [
  'Had to chase three times',
  'Same fault keeps coming back',
  'Nobody told us our contact had left',
  'Paying more for less',
  'Slow to answer the phone',
];

let made: Client[] | undefined;
function everybody(): Client[] {
  if (made) return made;
  const r = luck('Harbour IT Support');
  const seen = new Set<string>();
  const called = (): [string, Client['sector']] => {
    for (;;) {
      const sector = r.pick(SECTORS);
      const base = `${r.pick(WORDS)} ${r.pick(sector.ends)}`;
      if (seen.has(base)) continue;
      seen.add(base);
      const form =
        sector.name === 'Charity' ? '' : r.pick([' Ltd', ' Ltd', ' Ltd', sector.name === 'Legal' ? ' LLP' : '', '']);
      return [base + form, sector];
    }
  };
  const starts = Array.from({ length: 395 }, () => add(date(2012, 3, 1), Math.floor(r.next() ** 0.6 * 4290)));
  for (let m = 0; m < MONTHS; m++)
    for (let n = r.count(6.5); n > 0; n--) starts.push(add(monthsOn(FIRST, m), r.whole(0, 27)));
  starts.sort((a, b) => a.getTime() - b.getTime());
  let n = 0;
  const accounts = new Map<string, number>();
  made = starts.map((since) => {
    // Numbers are skipped for enquiries that came to nothing
    n += r.chance(0.12) ? 2 : 1;
    const [name, sector] = called();
    // The accounts program has its own way: four letters and a number
    const letters = name.slice(0, 4).toUpperCase();
    const count = (accounts.get(letters) ?? 0) + 1;
    accounts.set(letters, count);
    return live(n, `${letters}${String(count).padStart(3, '0')}`, name, sector, since);
  });
  return made;
}

/** How the same company is written by somebody else. */
function otherwise(r: Luck, name: string): string {
  const change = r.next();
  if (change < 0.5) return name;
  if (change < 0.72) return name.replace(/ (Ltd|LLP)$/, '');
  if (change < 0.82) return name.replace(/ Ltd$/, ' Limited');
  if (change < 0.9) return name.toUpperCase();
  if (change < 0.95) return name.replace('&', 'and').replace(/e(\w)/, '$1e');
  return `${name} `;
}

const two = (n: number) => String(n).padStart(2, '0');
const british = (d: Date | null) =>
  d ? `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}` : '';
const stamp = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace('T', ' ') : '');
const money = (n: number) => n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const REASONS: Record<Cause, string[]> = {
  service: ['Unhappy with service', 'Moved to another provider', 'Too many repeat faults', ''],
  money: ['Cutting costs', 'Closed the office', 'Cannot afford it', ''],
  handover: ['Moved to another provider', 'Followed Callum', 'Relationship', ''],
  drifting: ['Moved to another provider', 'Brought IT in house', ''],
  price: ['Price', 'Price increase', 'Found cheaper'],
  nothing: ['Moved to another provider', 'Bought by a group with its own IT', ''],
  closed: ['Ceased trading', 'Company closed'],
};

/** What each system of the firm would export at the end of this day. */
export function sampleFirm(on: Date) {
  const end = new Date(on.getTime() + DAY - 1);
  const past = (d: Date | null) => (d && d <= end ? d : null);
  const clients = everybody().filter((c) => c.since <= on);
  const at = (c: Client) => c.months.findLast((m) => m.start <= on);
  const gone = (c: Client) => Boolean(past(c.left));
  const email = (c: Client) => {
    const site = c.name
      .replace(/ (Ltd|LLP)$/, '')
      .toLowerCase()
      .replaceAll(/[^a-z]/g, '');
    return `${c.contact.toLowerCase().replace(' ', '.')}@${site}.example`;
  };

  const crm: SampleTable = {
    name: 'clients',
    head: 'Client ID|Company Name|Accounts Ref|Sector|Town|Postcode Area|Main Contact|Contact Email|Contact Phone|Account Manager|Manager Since|Plan|People Covered|Monthly Fee|Client Since|Payment Method|How They Found Us|Status|Leaving Date|Leaving Reason'.split(
      '|',
    ),
    rows: clients.map((c) => {
      const r = luck(`crm ${c.id}`);
      const month = at(c) ?? c.months[0];
      const noticed = past(c.notice);
      const status = gone(c)
        ? r.pick(['Left', 'Left', 'Left', 'LEFT', 'Cancelled'])
        : noticed
          ? 'Notice given'
          : r.pick(['Active', 'Active', 'Active', 'Active', 'Active', 'active', 'Live']);
      const sector = r.chance(0.12) && c.sector.also.length ? r.pick(c.sector.also) : c.sector.name;
      return [
        c.id,
        c.name,
        c.account,
        r.chance(0.04) ? '' : sector,
        r.chance(0.03) ? '' : c.town[0],
        r.chance(0.06) ? '' : c.town[1],
        c.contact,
        r.chance(0.05) ? '' : email(c),
        r.chance(0.1) ? '' : c.phone,
        month?.manager ?? '',
        british(c.managerSince <= on ? c.managerSince : c.since),
        c.plan,
        month?.seats ?? 0,
        `£${money(month?.fee ?? 0)}`,
        british(c.since),
        c.pays,
        r.chance(0.25) ? '' : c.found,
        status,
        noticed ? british(c.left) : '',
        noticed && c.cause ? r.pick(REASONS[c.cause]) : '',
      ];
    }),
  };
  // Three were put in twice, and somebody once tried the system out
  for (const i of [40, 171, 266]) {
    const row = crm.rows[i];
    if (row)
      crm.rows.push(row.map((v, n) => (n === 0 ? `HB-${9000 + i}` : n === 1 ? `${v} (duplicate, do not use)` : v)));
  }
  crm.rows.push([
    'HB-9999',
    'ZZ Test Client',
    'TEST01',
    ...Array(8).fill(''),
    'Essential',
    1,
    '£0.00',
    '01/01/2020',
    '',
    '',
    'Active',
    '',
    '',
  ]);

  let number = 20_400;
  const bills = clients
    .flatMap((c) => c.invoices.filter((i) => i.at <= on).map((i) => ({ c, i })))
    .sort((a, b) => a.i.at.getTime() - b.i.at.getTime() || a.c.id.localeCompare(b.c.id));
  const invoices: SampleTable = {
    name: 'invoices',
    head: 'Invoice No|Invoice Date|Due Date|Account|Customer|Description|Net|VAT|Total|Status|Paid On'.split('|'),
    rows: bills.flatMap(({ c, i }) => {
      const r = luck(`bill ${c.id} ${i.at.getTime()} ${i.net}`);
      const due = add(i.at, 30);
      const paid = past(i.paidAt);
      const vat = Math.round(i.net * 20) / 100;
      const line = (no: number, what: string, sign: number, status: string, day: Date | null): Cell[] => [
        `INV-${no}`,
        british(i.at),
        british(due),
        c.account,
        otherwise(luck(`accounts ${c.id}`), c.name).trim(),
        what,
        money(sign * i.net),
        money(sign * vat),
        money(sign * (i.net + vat)),
        status,
        british(day),
      ];
      const rows = [line(++number, i.what, 1, paid ? 'Paid' : due < on ? 'Overdue' : 'Awaiting payment', paid)];
      // Now and then one is wrong, and is taken back
      if (r.chance(0.006)) rows.push(line(++number, `Credit: ${i.what}`, -1, 'Credit note', paid));
      return rows;
    }),
  };

  let ticket = 61_200;
  const asked = clients
    .flatMap((c) => c.tickets.filter((k) => k.at <= end).map((k) => ({ c, k })))
    .sort((a, b) => a.k.at.getTime() - b.k.at.getTime() || a.c.id.localeCompare(b.c.id));
  const tickets: SampleTable = {
    name: 'support-tickets',
    head: 'Ticket|Opened|Client ID|Client|Raised By|Subject|Category|Priority|Handled By|First Reply (minutes)|Status|Closed|Reopened|Rating'.split(
      '|',
    ),
    rows: asked.map(({ c, k }) => {
      const r = luck(`ticket ${c.id} ${k.at.getTime()}`);
      const closed = past(k.solvedAt);
      return [
        ++ticket,
        stamp(k.at),
        r.chance(0.03) ? '' : c.id,
        c.name,
        k.by,
        k.subject,
        r.chance(0.02) ? '' : k.category,
        k.priority,
        k.agent,
        k.at.getTime() + k.answeredAfter * 60_000 <= end.getTime() ? k.answeredAfter : '',
        closed ? 'Closed' : 'Open',
        stamp(closed),
        k.reopened && closed ? 'Yes' : 'No',
        closed ? (k.score ?? '') : '',
      ];
    }),
  };

  const contracts: SampleTable = {
    name: 'contracts',
    head: 'Contract|Client ID|Client|Plan|Signed|Starts|Ends|Months|People|Price Each|Renews Itself|Notice (days)'.split(
      '|',
    ),
    rows: clients.flatMap((c) =>
      c.contracts
        .filter((k) => k.signed <= on)
        .map((k, i) => [
          `${c.id}/${i + 1}`,
          c.id,
          c.name,
          k.plan,
          k.signed,
          k.start,
          k.end,
          k.term || null,
          k.seats,
          Math.round(k.each * 100) / 100,
          k.end ? 'Yes' : 'Monthly',
          k.end ? 60 : 30,
        ]),
    ),
  };

  const survey: SampleTable = {
    name: 'satisfaction-survey',
    head: ['Sent', 'Company', 'How likely are you to recommend us? (0 to 10)', 'Comments'],
    rows: clients
      .flatMap((c) => c.survey.filter((s) => s.at <= on).map((s) => ({ c, s })))
      .sort((a, b) => a.s.at.getTime() - b.s.at.getTime() || a.c.id.localeCompare(b.c.id))
      .map(({ c, s }) => [
        british(s.at),
        otherwise(luck(`survey ${c.id} ${s.at.getTime()}`), c.name),
        s.score,
        s.words,
      ]),
  };

  const left = clients.filter(gone);
  const causes: Partial<Record<Cause, number>> = {};
  for (const c of left) if (c.cause) causes[c.cause] = (causes[c.cause] ?? 0) + 1;
  return {
    tables: { crm, invoices, tickets, contracts, survey },
    /** What really happened, which none of the files says. */
    truth: {
      clients: clients.length,
      here: clients.length - left.length,
      left: left.length,
      onNotice: clients.filter((c) => past(c.notice) && !gone(c)).map((c) => c.id),
      causes,
    },
  };
}
