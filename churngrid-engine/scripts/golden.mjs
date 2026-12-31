// Facts as the prototype works them out for its made-up companies, for `tests/test_golden.py` to compare with.
// Run it again when the prototype's calculations change: node scripts/golden.mjs. Expects the folder of the plan beside
// this one.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const file of ['engine', 'mock']) {
  const path = join(root, '..', 'churngrid-plan', 'prototype', 'js', `${file}.js`);
  runInThisContext(readFileSync(path, 'utf8'), { filename: path });
}
const { E, MOCK } = globalThis;
// Everything is made up around this day, so that the file is the same whenever it is made
const NOW = E.toDay('2026-12-15');
E.today = () => NOW;

const TYPES = { yesno: 'yes_no', longtext: 'long_text' };
const KINDS = { num: 'number', cat: 'category', yes: 'yes_no' };
const tidy = (v) => (v === undefined || v === null || Number.isNaN(v) ? null : typeof v === 'number' ? +v.toPrecision(9) : v);

/** A table as the prototype keeps it. */
function table(name, cols, rows) {
  const t = { key: name, name: E.label(name), cols, rows };
  t.profile = E.profile(t);
  return t;
}

/** The same in the shapes of the contract, with values typed as the reader leaves them. */
function translate({ name, tables, horizon, change = () => {} }) {
  const ids = new Map(tables.map((t, i) => [t.key, `tbl_${String(i + 1).padStart(26, '0')}`]));
  const map = E.suggestMap(tables);
  change(map, tables);
  const recipe = { steps: E.suggestRecipe(tables, map) };
  const suggested = recipe.steps.map((s) => ({ title: s.title, why: s.why, on: s.on }));
  const step = (s) => {
    const p = s.params;
    const base = { id: s.id, on: s.on, kind: s.kind === 'tidyids' ? 'tidy_ids' : s.kind };
    const t = ids.get(s.table);
    switch (s.kind) {
      case 'spellings':
        return { ...base, column: p.col, fix: Object.entries(p.fix).map(([was, becomes]) => ({ was: was.trim(), becomes })).filter((f) => f.was !== f.becomes) };
      case 'join':
      case 'since':
        return { ...base, table: t };
      case 'ratio':
        return { ...base, over: p.a, under: p.b };
      case 'late':
        return { ...base, table: t, due: p.due, paid: p.paid, days: p.days };
      case 'count':
      case 'trend':
        return { ...base, table: t, days: p.days };
      case 'mean':
        return { ...base, table: t, column: p.col, days: p.days };
      case 'lookup':
        return { ...base, table: t, column: p.col };
      case 'companies':
        return { ...base, column: p.col };
      default:
        return base;
    }
  };
  // The number of an invoice or a call, and long notes, which only make the file longer
  const used = (t, c) => t.key === map.main || (c.type !== 'longtext' && !/^(invoice|ticket|call)_id$/.test(c.name));
  const typed = (t) => {
    const keep = t.profile.map((c, i) => [c, i]).filter(([c]) => used(t, c));
    const cell = (c, v) => {
      if (E.isBlank(v)) return null;
      if (c.type === 'date') return E.iso(E.toDay(v)) || null;
      if (c.type === 'number') return tidy(E.toNum(v));
      if (c.type === 'yesno') return E.toYes(v) === null ? null : E.toYes(v) === 1;
      return String(v).trim();
    };
    return {
      table: ids.get(t.key),
      name: t.name,
      columns: keep.map(([c]) => ({ name: c.name, type: TYPES[c.type] ?? c.type })),
      rows: t.rows.map((r) => keep.map(([c, i]) => cell(c, r[i]))),
    };
  };
  const main = tables.find((t) => t.key === map.main);
  const outcome = { kind: map.outcome.kind === 'yesno' ? 'yes_no' : 'date', column: map.outcome.col, at: map.outcome.at ?? null };
  const past = E.buildRows(tables, map, recipe, { train: true, now: NOW, horizon });
  const now = E.buildRows(tables, map, recipe, { asOf: NOW });
  const values = (r) => past.feats.map((f) => tidy(r.x[f.key]));
  return {
    name,
    today: E.iso(NOW),
    horizon,
    map: {
      main: ids.get(map.main), id: map.id, name: map.name, owner: map.owner, start: map.start, term: map.term, money: map.money,
      outcome,
      columns: main.profile.map((c) => ({ name: c.name, use: map.use[c.name] })),
      joins: map.joins.map((j) => ({ table: ids.get(j.table), by: j.by, column: j.key, main: j.main, date: j.date, single: !!j.one, on: j.on })),
    },
    names: map.joins.filter((j) => j.by === 'name').map((j) => ({ table: ids.get(j.table), links: Object.entries(j.links).map(([n, l]) => ({ name: n, record: l.id })) })),
    recipe: { steps: recipe.steps.map(step) },
    suggested,
    checks: E.readiness(past, map, tables).map((c) => ({ key: c.key, level: c.level, title: c.title })),
    tables: tables.map(typed),
    facts: past.feats.map((f) => ({ label: f.label, kind: KINDS[f.kind] })),
    past: past.rows.map((r) => [r.id, E.iso(r.asOf), r.y === 1, ...values(r)]),
    now: now.rows.map((r) => [r.id, ...values(r)]),
  };
}

const { COLS } = MOCK;
const it = MOCK.universe(41, 45);
const accounts = MOCK.details(41, 45);
const calls = MOCK.calls(41, 45);
const late = MOCK.reviews(12);
const deals = MOCK.deals(77);
const small = MOCK.universe(5, 46);
const cases = [
  {
    name: 'IT support contracts, with invoices, tickets, account details and a call log',
    horizon: 90,
    tables: [
      table('clients', COLS.clients, it.clients),
      table('invoices', COLS.invoices, it.invoices),
      table('tickets', COLS.tickets, it.tickets),
      table('account_details', accounts.cols, accounts.rows),
      table('call_log', calls.cols, calls.rows),
    ],
    // A person approves every name that only one client has
    change(map, tables) {
      const join = map.joins.find((j) => j.by === 'name');
      const [main, other] = [map.main, join.table].map((key) => tables.find((t) => t.key === key));
      for (const m of E.nameMatches(main, map, other, join)) if (m.how === 'same') join.links[m.v] = { id: m.cands[0].id };
      E.joinStats(tables, map, join);
    },
  },
  { name: 'Payroll accounts that may pay late', horizon: 30, tables: [table('quarterly_reviews', late.cols, late.rows.slice(0, 500))] },
  { name: 'Deals that may be lost', horizon: 60, tables: [table('deals', deals.cols, deals.rows.slice(-300))] },
  { name: 'Cleaning contracts, too few to learn from', horizon: 90, tables: [table('companies', COLS.companies, small.clients)] },
];
const ABOUT = 'Every company, person and number here is made up. Written by scripts/golden.mjs.';
// One row on each line, so that a change can be read
const text = JSON.stringify({ about: ABOUT, cases: cases.map(translate) }, (_, v) => (Array.isArray(v) && !v.some((x) => typeof x === 'object' && x !== null) ? `\u0001${JSON.stringify(v)}\u0001` : v), 1)
  .replace(/"\u0001|\\u0001"|"\\u0001(.*?)\\u0001"/g, (_, inner) => (inner === undefined ? '' : JSON.parse(`"${inner}"`)));
JSON.parse(text);
writeFileSync(join(root, 'tests', 'golden.json'), `${text}\n`);
console.log(`Wrote ${Math.round(text.length / 1024)} KB`);
