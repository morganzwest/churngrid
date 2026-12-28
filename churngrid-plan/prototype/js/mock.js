/* Made-up companies, people and data. Nothing here describes a real organisation. */
'use strict';
(function (root) {
  const E = root.E, { rng, iso, addMonths, monthStart, sig } = E;
  const A = ['Alder', 'Bram', 'Cinder', 'Dun', 'Elm', 'Fen', 'Garth', 'Hazel', 'Ivel', 'Kest', 'Lark', 'Mill', 'Nether', 'Otter', 'Pend', 'Quill', 'Row', 'Sedge', 'Thorn', 'Under', 'Wex', 'Yarrow', 'Ash', 'Brindle', 'Copper', 'Drift'], B = ['mere', 'wick', 'field', 'ford', 'holt', 'combe', 'stead', 'gate', 'bourne', 'ley', 'croft', 'march'];
  const SECT = { Technology: ['Software', 'Systems', 'Digital'], Law: ['Legal', 'Solicitors', 'Law'], Health: ['Dental', 'Clinics', 'Care'], Construction: ['Builders', 'Joinery', 'Roofing'], Hospitality: ['Hotels', 'Kitchens', 'Bakery'], Logistics: ['Haulage', 'Freight', 'Couriers'], Retail: ['Homeware', 'Stores', 'Outfitters'] };
  const VAR = { Technology: ['Tech', 'IT', 'technology '], Law: ['Legal', 'law'], Health: ['Healthcare', 'health'], Construction: ['Construct.', 'CONSTRUCTION'], Hospitality: ['Hospitalty', 'hospitality'], Logistics: ['logistics'], Retail: ['RETAIL', 'retail '] };
  const PEOPLE = ['Priya Nand', 'Tom Ashdown', 'Marta Ilves', 'Dev Carrow', 'Lena Oakes'];
  const NOTE = { ok: ['New starter on Monday, please set up an account and laptop.', 'Password reset needed for two people in the office.', 'Please install the accounts package on the new machine.', 'Quick question about shared folder permissions, no rush.', 'Thanks for sorting the printer, all working well now.', 'Please add the new branch to the backup schedule.'], bad: ['This is the third time the server has gone down. We are frustrated.', 'Email is slow again and nobody called us back. Unacceptable.', 'Still broken after last week, the team cannot work.', 'We are unhappy with how long this took to fix.', 'Phones down again today, this is urgent and disappointing.'], price: ['Can we talk about the cost of the contract? It feels high.', 'We have had a cheaper quote and want to review our budget.', 'The last invoice was more than we expected, please explain the price.'] };
  const REASON = ['Moved to another supplier', 'Price', 'Service quality', 'Brought in-house', 'Business closed'];
  const poisson = (l, r) => { const L = Math.exp(-l); let k = 0, p = 1; do { k++; p *= r(); } while (p > L); return k - 1; };
  const pick = (a, r) => a[Math.floor(r() * a.length)];
  const uk = d => { const s = iso(d).split('-'); return `${s[2]}/${s[1]}/${s[0]}`; };

  function universe(seed, n, opts = {}) {
    const r = rng(seed), now = E.today(), first = addMonths(monthStart(now), -(opts.months || 32)), out = { clients: [], invoices: [], tickets: [] }, used = new Set(); let tk = 10400, inv = 50210;
    const sectors = Object.keys(SECT);
    for (let i = 0; i < n; i++) {
      const sector = pick(sectors, r); let name; do name = `${pick(A, r)}${pick(B, r)} ${pick(SECT[sector], r)}`; while (used.has(name)); used.add(name);
      const start = r() < 0.72 ? addMonths(first, -Math.floor(r() * 50)) + Math.floor(r() * 27) : addMonths(first, Math.floor(r() * (opts.months || 32) * 0.8)) + Math.floor(r() * 27), term = pick([12, 12, 12, 24, 24, 36], r), emp = Math.max(3, Math.round(Math.exp(2.6 + r() * 2.4))), rate = 26 + r() * 34, fee = Math.round(emp * rate / Math.pow(emp / 12, 0.22) / 5) * 5, id = `C-${1001 + i}`, luck = r() * 2 - 1;
      let trouble = 0, left = null; const T = [], I = [];
      for (let m = Math.max(0, Math.round((start - first) / 30.44)); ; m++) {
        const d0 = Math.max(start, addMonths(first, m)); if (d0 >= now) break;
        if (trouble > 0) trouble--; else if (r() < 0.04 + (luck < -0.4 ? 0.04 : 0)) trouble = 5 + Math.floor(r() * 6);
        const lam = Math.min(4, 0.35 + emp / 85 + (trouble ? 1.5 : 0));
        for (let k = poisson(lam, r); k > 0; k--) { const d = d0 + Math.floor(r() * 28), bad = trouble && r() < 0.62; if (d < now) T.push([`T-${tk++}`, id, iso(d), bad ? pick(['High', 'High', 'Normal'], r) : pick(['Normal', 'Normal', 'Low', 'High'], r), Math.round((bad ? 2 + r() * 6 : 0.4 + r() * 2.2) * 10) / 10, r() < 0.3 ? null : bad ? 1 + Math.floor(r() * 2.6) : 3 + Math.floor(r() * 2.8), bad ? pick(r() < 0.72 ? NOTE.bad : NOTE.price, r) : pick(NOTE.ok, r)]); }
        const issued = d0 + 1, due = issued + 14, late = Math.max(0, Math.round((trouble ? 9 : 1) + (r() - 0.45) * 12)), paid = due + late; if (issued < now) I.push([`INV-${inv++}`, id, iso(issued), iso(due), paid < now ? iso(paid) : null, fee]);
        let k = 1, ren = addMonths(start, term); while (ren <= d0 && k < 60) ren = addMonths(start, term * ++k); const toR = (ren - d0) / 30.44, ten = (d0 - start) / 30.44;
        const near = toR < 2.2 ? 2 : toR < 4 ? 0.9 : 0, z = -6.5 + (trouble ? 2.7 : 0) + near + (trouble && near ? 1.6 : 0) + (rate - 43) * 0.045 - Math.min(ten, 60) * 0.012 + (sector === 'Hospitality' ? 0.5 : 0) - luck * 0.4;
        if (ten > 2 && r() < sig(z)) { left = d0 + 5 + Math.floor(r() * 22); if (left >= now) left = null; break; }
      }
      const cut = left === null ? now : left; T.forEach(t => E.toDay(t[2]) < cut && out.tickets.push(t)); I.forEach(t => E.toDay(t[2]) < cut && out.invoices.push(t));
      let ren = addMonths(start, term), k = 1; while (ren <= cut && k < 60) ren = addMonths(start, term * ++k);
      const row = [id, name, r() < 0.1 ? pick(VAR[sector], r) : sector, r() < 0.05 ? null : emp, r() < 0.12 ? uk(start) : iso(start), r() < 0.02 ? null : term, iso(ren), fee, pick(PEOPLE, r), `DEMO${String(4100 + i * 7).padStart(5, '0')}`, left === null ? 'Active' : 'Closed', left === null ? null : iso(left), left === null ? null : pick(REASON, r)];
      out.clients.push(row); if (r() < 0.012) { const dup = [...row]; dup[3] = null; dup[8] = null; out.clients.push(dup); }
    }
    return out;
  }
  const COLS = { clients: ['client_id', 'client_name', 'sector', 'employees', 'start_date', 'contract_months', 'renewal_date', 'monthly_fee', 'account_manager', 'company_number', 'status', 'left_on', 'cancellation_reason'], invoices: ['invoice_id', 'client_id', 'issued_on', 'due_on', 'paid_on', 'amount'], tickets: ['ticket_id', 'client_id', 'opened_on', 'priority', 'hours', 'satisfaction', 'note'], companies: ['company_id', 'name', 'industry', 'numberofemployees', 'contract_start', 'contract_term_months', 'next_renewal', 'monthly_revenue', 'company_owner', 'registration_number', 'lifecycle_stage', 'churn_date', 'churn_reason'], staff: ['staff_id', 'staff_name', 'office', 'joined'] };

  function reviews(seed) { // one row per account and quarter, with a yes/no outcome
    const r = rng(seed), now = E.today(), rows = [], names = new Set(); let id = 7001;
    for (let i = 0; i < 118; i++) { const sector = pick(Object.keys(SECT), r); let name; do name = `${pick(A, r)}${pick(B, r)} ${pick(SECT[sector], r)}`; while (names.has(name)); names.add(name); const emp = Math.max(4, Math.round(Math.exp(2.4 + r() * 2.5))), habit = r() * 2 - 1; let days = 12 + Math.max(-6, habit * 14);
      for (let q = 9; q >= 0; q--) { const at = addMonths(monthStart(now), -3 * q) + 4, open = poisson(1 + (habit > 0.3 ? 1.4 : 0.2), r), disp = r() < 0.08 + (habit > 0.4 ? 0.12 : 0) ? 1 + Math.floor(r() * 2) : 0; days = Math.max(0, days * 0.7 + (12 + habit * 12) * 0.3 + (r() - 0.5) * 9); const total = Math.round(emp * (34 + r() * 14) * 3 / 10) * 10, y = r() < sig(-2.9 + days * 0.075 + open * 0.35 + disp * 0.9) ? 'Yes' : 'No'; rows.push([`R-${id++}`, name, iso(at), sector, emp, Math.round(days * 10) / 10, open, disp, total, r() < 0.5 ? 'Direct debit' : pick(['Bank transfer', 'Card'], r), pick(PEOPLE, r), q === 0 ? null : y]); } }
    return { cols: ['review_id', 'account_name', 'review_date', 'sector', 'employees', 'average_days_to_pay', 'open_invoices', 'disputed_invoices', 'invoice_total', 'payment_method', 'account_manager', 'paid_late'], rows };
  }

  function deals(seed) { // HubSpot deals, as they stood when the proposal went out, with the result once known
    const r = rng(seed), now = E.today(), rows = [], names = new Set();
    for (let i = 0; i < 620; i++) { const open = i >= 556, sector = pick(Object.keys(SECT), r); let name; do name = `${pick(A, r)}${pick(B, r)} ${pick(SECT[sector], r)}`; while (names.has(name)); names.add(name); const at = open ? now - Math.floor(r() * 45) : now - 60 - Math.floor((556 - i) / 556 * 640), src = pick(['Referral', 'Website', 'Website', 'Event', 'Cold call'], r), calls = poisson(3, r), mails = poisson(6, r), quiet = Math.round(r() * r() * 34), days = Math.round(6 + r() * 60), amt = Math.round(Math.exp(7.6 + r() * 2.6) / 50) * 50, disc = r() < 0.6 ? 0 : Math.round(r() * 20), cons = 1 + poisson(1.1, r);
      const z = -0.55 + quiet * 0.1 + (days - 30) * 0.022 - calls * 0.17 - (cons - 2) * 0.5 + (src === 'Cold call' ? 0.9 : src === 'Referral' ? -0.9 : 0) + (amt > 12000 ? 0.4 : 0); rows.push([String(31400000000 + i * 137), name, iso(at), sector, src, amt, days, calls, mails, cons, quiet, disc, pick(PEOPLE, r), open ? null : r() < sig(z) ? 'Yes' : 'No']); }
    return { cols: ['hs_object_id', 'dealname', 'proposal_date', 'industry', 'lead_source', 'amount', 'days_to_proposal', 'calls_logged', 'emails_logged', 'number_of_contacts', 'days_since_last_reply', 'discount_percent', 'deal_owner', 'lost'], rows };
  }
  /* What each simulated connection offers. Rows come from one made-up company per workspace, so IDs match across sources. */
  const cache = new Map();
  const uni = (seed, n) => { const k = seed + ':' + n; if (!cache.has(k)) cache.set(k, universe(seed, n)); return cache.get(k); };
  function catalogue(type, seed, n) {
    const u = uni(seed, n), t = (name, cols, rows, label) => ({ name, cols, rows, label: label || name });
    const clients = t('clients', COLS.clients, u.clients), invoices = t('invoices', COLS.invoices, u.invoices), tickets = t('tickets', COLS.tickets, u.tickets), staff = t('staff', COLS.staff, PEOPLE.map((p, i) => [`S-${i + 1}`, p, i % 2 ? 'Leeds' : 'Bristol', '2021-0' + (i + 1) + '-04']));
    if (type === 'hubspot') { const d = deals(seed), ends = new Date().toISOString().slice(0, 10), people = u.clients.map((c, i) => [String(51200000000 + i * 91), c[0], ['Sam', 'Alex', 'Robin', 'Jo'][i % 4], `Example ${i + 1}`, `office${i + 1}@client.example`, ['Owner', 'Office manager', 'Finance'][i % 3], ends]);
      return [t('companies', COLS.companies, u.clients, 'Companies'), t('contacts', ['hs_object_id', 'Company ID', 'firstname', 'lastname', 'email', 'jobtitle', 'lastmodifieddate'], people, 'Contacts'), t('deals', d.cols, d.rows, 'Deals'), t('hubspot_tickets', COLS.tickets, u.tickets, 'Tickets')]; }
    if (['xero', 'quickbooks', 'sage'].includes(type)) { const b = books(type, seed, n); return [t(type + '_invoices', b.cols, b.rows, 'Sales invoices')]; }
    if (type === 's3') return [t('invoices', COLS.invoices, u.invoices, 'invoices/*.parquet'), t('tickets', COLS.tickets, u.tickets, 'tickets/2026.csv'), t('clients', COLS.clients, u.clients, 'exports/clients.csv')];
    return [clients, invoices, tickets, staff];
  }
  /* Two tables that do not share the client ID, for trying the harder joins. They use their own random numbers, so nothing else changes. */
  function details(seed, n) { // company numbers written untidily, one row for each company, no dates
    const u = uni(seed, n), r = rng(seed + 501), cn = COLS.clients.indexOf('company_number'), seen = new Set(), rows = [];
    for (const c of u.clients) { const k = c[cn]; if (seen.has(k)) continue; seen.add(k); const sites = 1 + poisson(0.8, r), tier = pick(['Gold', 'Silver', 'Silver', 'Bronze'], r), reg = pick(['North', 'Midlands', 'South', 'Wales', 'Scotland'], r), dd = r() < 0.7 ? 'Yes' : 'No', q = r(), num = k.slice(4), miss = r() < 0.03; if (!miss) rows.push([q < 0.5 ? k : q < 0.7 ? 'demo ' + num.replace(/^0+/, '') : q < 0.85 ? 'DEMO-' + num : 'DEMO' + num.replace(/^0+/, ''), tier, reg, sites, dd]); }
    return { cols: ['company_no', 'service_tier', 'region', 'sites', 'direct_debit'], rows };
  }
  const OTHERS = ['Saltmarsh Studios', 'Fernhill Print Works', 'Kingsley Moor Farms Ltd', 'Bluegate Theatre Trust', 'Tarn Valley Cycles', 'Whitcombe Parish Hall', 'Orchard Row Nursery', 'Pinnock Lane Garage', 'Selwyn Harbour Boats', 'Tolland Glassworks Limited'];
  function calls(seed, n) { // a call log that names companies the way people type them
    const u = uni(seed, n), r = rng(seed + 902), now = E.today(), rows = [], seen = new Set(), si = COLS.clients.indexOf('start_date'), li = COLS.clients.indexOf('left_on'); let id = 3001;
    const typo = s => { const i = 3 + Math.floor(r() * (s.length - 5)); return r() < 0.5 ? s.slice(0, i) + s.slice(i + 1) : s.slice(0, i) + s[i] + s.slice(i); };
    const spelt = s => { const q = r(); return q < 0.2 ? s : q < 0.48 ? s + pick([' Ltd', ' Limited', ' LTD.', ' Ltd.'], r) : q < 0.6 ? s.toUpperCase() : q < 0.7 ? 'The ' + s + ' Company' : q < 0.9 ? typo(s) : s.replace(/(\w{3,4})\w*$/, '$1.') + (r() < 0.5 ? ' Ltd' : ''); };
    const add = (name, from, to) => { for (let k = 1 + poisson(2.2, r); k > 0; k--) { const d = from + Math.floor(r() * Math.max(1, to - from)); if (d < to) rows.push([`CALL-${id++}`, name, iso(d), 2 + Math.floor(r() * r() * 50), pick(['Reached', 'Reached', 'Voicemail', 'Asked to call back'], r)]); } };
    for (const c of u.clients) { if (seen.has(c[0])) continue; seen.add(c[0]); if (r() < 0.25) continue; const end = E.toDay(c[li]) || now; add(spelt(c[1]), Math.max(E.toDay(c[si]), end - 540), end); }
    for (const o of OTHERS) add(o, now - 400, now); rows.sort((a, b) => a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);
    return { cols: ['call_id', 'company', 'called_on', 'minutes', 'result'], rows };
  }
  /* Sales invoices as each accounting service hands them over, with the customer copied on to every invoice. They bill the same
     made-up companies, but name them in their own way: Xero by account number, Sage by a reference, QuickBooks only by name. */
  function books(type, seed, n) {
    const u = uni(seed, n), r = rng(seed + 1303), who = new Map(u.clients.map(c => [c[0], c[1]])), blank = new Set(), how = {}, seen = new Set();
    for (const c of u.clients) { if (seen.has(c[0])) continue; seen.add(c[0]); if (r() < 0.02) blank.add(c[0]); const q = r(); how[c[0]] = q < 0.6 ? c[1] : q < 0.85 ? c[1] + ' Ltd' : c[1] + ' Limited'; }
    const rows = u.invoices.map((i, k) => { const id = i[1], owed = i[4] === null ? i[5] : 0, no = i[0].slice(4);
      if (type === 'xero') return [`demo-${(k + 4096).toString(16)}`, 'INV-' + no, how[id], blank.has(id) ? null : id.replace('-', ''), i[2], i[3], i[4], i[5], owed, owed ? 'AUTHORISED' : 'PAID'];
      if (type === 'sage') return ['SI-' + no, how[id], blank.has(id) ? null : id.toLowerCase(), i[2], i[3], i[4], i[5], owed, owed ? 'Unpaid' : 'Paid'];
      return [no, how[id], i[2], i[3], i[4], i[5], owed]; });
    return { xero: { cols: ['invoice_id', 'invoice_number', 'contact_name', 'account_number', 'issued_on', 'due_on', 'paid_on', 'total', 'amount_due', 'status'], rows }, sage: { cols: ['invoice_id', 'contact_name', 'customer_reference', 'issued_on', 'due_on', 'paid_on', 'total', 'outstanding', 'status'], rows }, quickbooks: { cols: ['doc_number', 'customer_name', 'issued_on', 'due_on', 'paid_on', 'total', 'balance'], rows } }[type];
  }
  root.MOCK = { books, details, calls, universe: uni, reviews, deals, catalogue, COLS, PEOPLE };
})(typeof window === 'undefined' ? globalThis : window);
