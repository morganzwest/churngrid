/* ChurnGrid prototype engine. Real calculations on made-up data, all in this browser tab.
   One function, buildRows(), makes the facts for training, batch scoring and single records,
   so a record is always treated the same way (BUILD_PLAN FR-60). */
'use strict';
(function (root) {
  /* ---------- small helpers ---------- */
  const isBlank = v => v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (typeof v === 'number' && Number.isNaN(v));
  const hash32 = s => { let h = 2166136261; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rng = a => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const sig = z => 1 / (1 + Math.exp(-z));
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const median = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  /* ---------- dates: whole days since 1970, always UTC ---------- */
  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  const mk = (y, m, d) => { if (y < 100) y += 2000; const t = Date.UTC(y, m, d), x = new Date(t); return x.getUTCMonth() === m && x.getUTCDate() === d && y > 1900 && y < 2200 ? Math.round(t / 864e5) : null; };
  const dayCache = new Map();
  function toDay(v) {
    if (isBlank(v)) return null;
    if (typeof v === 'number') return v > 20000 && v < 80000 ? Math.round(v) - 25569 : null; // spreadsheet serial date
    const s = String(v).trim();
    if (dayCache.has(s)) return dayCache.get(s);
    let m, r = null;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/))) r = mk(+m[1], m[2] - 1, +m[3]);
    else if ((m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/))) r = mk(+m[3], m[2] - 1, +m[1]);
    else if ((m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{2,4})$/)) && MONTHS[m[2].toLowerCase()] !== undefined) r = mk(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
    if (dayCache.size > 50000) dayCache.clear();
    dayCache.set(s, r);
    return r;
  }
  const iso = d => d === null || d === undefined ? '' : new Date(d * 864e5).toISOString().slice(0, 10);
  const addMonths = (d, n) => { const x = new Date(d * 864e5), y = x.getUTCFullYear(), m = x.getUTCMonth() + n, last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); return Math.round(Date.UTC(y, m, Math.min(x.getUTCDate(), last)) / 864e5); };
  const today = () => { const d = new Date(); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5); };
  const monthStart = d => { const x = new Date(d * 864e5); return Math.round(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), 1) / 864e5); };

  function toNum(v) {
    if (isBlank(v)) return NaN;
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const s = String(v).trim().replace(/^[£$€]\s?/, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(/%$/, '');
    return /^-?\d+(\.\d+)?$/.test(s) ? +s : NaN;
  }
  const YES = new Set(['yes', 'y', 'true', '1', 'left', 'churned', 'cancelled', 'canceled', 'lost', 'late']);
  const NO = new Set(['no', 'n', 'false', '0', 'active', 'stayed', 'current', 'live', 'on time']);
  const toYes = v => { if (isBlank(v)) return null; const s = String(v).trim().toLowerCase(); return YES.has(s) ? 1 : NO.has(s) ? 0 : null; };

  /* ---------- profiling: work out what each column holds ---------- */
  const NO_ANSWER = new Set(['?', '-', 'n/a', 'na', 'n/k', 'none', 'null', 'unknown', 'not known', 'not sure', 'tbc', '#n/a']);
  /* Something to join by, and never to add up or average */
  function isId(name, vals, distinct, sample, number) {
    if (sample.some(v => String(v).length >= 40) || sample.filter(v => /[.,]\d/.test(String(v))).length >= 0.05 * sample.length) return false;
    const many = distinct > 40;
    if ((/(^|_|\b)(id|ref|code|no|number|key|crn)$/i.test(name) && distinct > 0.9 * vals.length) || (many && /(^|_|\b)(id|ref)$|[a-z]Id$/i.test(name))) return true;
    if (number) return /^(account|booking|case|contract|invoice|job|order|policy|ticket)$/i.test(name) && distinct === vals.length && distinct > 10;
    return many && sample.filter(v => /^[A-Za-z][A-Za-z0-9/_.-]*\d[A-Za-z0-9/_.-]*$/.test(String(v).trim())).length >= 0.95 * sample.length;
  }
  function profile(table) {
    const n = table.rows.length;
    return table.cols.map((name, j) => {
      const all = table.rows.map(r => r[j]), vals = all.filter(v => !isBlank(v)), sample = vals.length > 600 ? vals.filter((_, i) => i % Math.ceil(vals.length / 600) === 0) : vals;
      const distinct = new Set(vals.map(v => String(v).trim())), share = f => sample.length ? sample.filter(f).length / sample.length : 0;
      const nameIsDate = /date|_on$|_at$|start|renew|since|until|opened|issued|paid_on|due/i.test(name);
      const pDate = share(v => typeof v === 'number' ? nameIsDate && toDay(v) !== null : toDay(v) !== null), pNum = share(v => !Number.isNaN(toNum(v))), pYes = share(v => toYes(v) !== null);
      let type = 'text';
      if (!vals.length) type = 'empty';
      else if (pYes > 0.95 && distinct.size <= 4 && [...distinct].every(v => toYes(v) !== null || NO_ANSWER.has(v.toLowerCase()))) type = 'yesno';
      else if (pDate > 0.8) type = 'date';
      else if (isId(name, vals, distinct.size, sample, pNum > 0.9)) type = 'id';
      else if (pNum > 0.9) type = 'number';
      else if (share(v => String(v).length > 28) > 0.5 && distinct.size > 12) type = 'longtext';
      else if (distinct.size <= 40 || distinct.size < vals.length * 0.1) type = 'category';
      const bad = type === 'date' ? vals.filter(v => toDay(v) === null).length : type === 'number' ? vals.filter(v => Number.isNaN(toNum(v))).length : 0;
      const p = { name, type, blanks: n - vals.length, n, distinct: distinct.size, unique: distinct.size === vals.length && vals.length === n, bad, examples: [...distinct].slice(0, 3) };
      if (type === 'number') { const x = vals.map(toNum).filter(v => !Number.isNaN(v)); p.min = Math.min(...x.slice(0, 5000)); p.max = Math.max(...x.slice(0, 5000)); p.median = median(x); }
      if (type === 'date') { const x = vals.map(toDay).filter(v => v !== null); p.min = x.reduce((a, b) => Math.min(a, b), 1e9); p.max = x.reduce((a, b) => Math.max(a, b), -1e9); }
      return p;
    });
  }

  /* ---------- matching rows between tables: by a shared ID, or by names a person has approved ---------- */
  const rawId = v => isBlank(v) ? null : String(v).trim();
  /* Ignores capitals, leading zeros, spaces and punctuation. 1-23 and 12-3 stay different. Mixed-case IDs of 15 or 18 characters keep their case. */
  function tidyId(v) { const r = rawId(v); if (r === null) return null; if (/^([A-Za-z0-9]{15}|[A-Za-z0-9]{18})$/.test(r) && /[a-z]/.test(r) && /[A-Z]/.test(r) && /\d/.test(r)) return r; const s = r.normalize('NFKC').toLowerCase(); return s.replace(/[^\p{L}\p{N}]+/gu, (m, i) => /\d/.test(s[i - 1] || '') && /\d/.test(s[i + m.length] || '') ? '-' : '').replace(/(^|\D)0+(?=\d)/g, '$1') || r; }
  const LEGAL = /(^| )(limited|ltd|llp|lp|plc|incorporated|inc|corporation|corp|company|co|cic|gmbh|bv|sarl|srl|pty)(?= |$)/g;
  function tidyName(v) { const a = String(v ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['’.]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(), b = a.replace(LEGAL, ' ').replace(/^ *the /, '').replace(/ +/g, ' ').trim(); return b || a; }
  const pairs = s => { const t = s.replace(/ /g, ''), m = new Map(); for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return { m, n: Math.max(1, t.length - 1) }; };
  const alike = (a, b) => { let k = 0; for (const [g, n] of a.m) { const o = b.m.get(g); if (o) k += Math.min(n, o); } return 2 * k / (a.n + b.n); };
  /* Written where there is no ID. Whoever had one of these as their own would get the rows of everybody without one */
  const NO_ID = new Set(['n/a', '#n/a', 'na', 'n.a.', 'n/k', 'none', 'nil', 'null', 'unknown', 'not known', 'tbc', 'tba']), isIdText = k => k !== null && /[\p{L}\p{N}]/u.test(k) && !NO_ID.has(k.toLowerCase());
  /* One place decides which record a joined row belongs to. An ID that points to two records, or that would become the same as another once tidied, is never guessed at. */
  function linker(main, map, j, tidy = true) {
    const ij = main.cols.indexOf(map.id), ids = new Set(main.rows.map(r => rawId(r[ij])));
    if (j.by === 'name') { const L = j.links || {}; return { to: v => { const l = L[rawId(v)]; return l && l.id && ids.has(l.id) ? l.id : null; }, tidied: () => false, shared: 0, clash: 0 }; }
    const kj = main.cols.indexOf(j.main || map.id), exact = new Map(), loose = new Map(); /* a record whose own ID is blank or shared is unknown there, and not without rows */ let shared = 0, clash = 0;
    for (const r of main.rows) { const id = rawId(r[ij]), k = rawId(r[kj]); if (id === null || !isIdText(k)) continue; if (!exact.has(k)) exact.set(k, id); else if (exact.get(k) && exact.get(k) !== id) { exact.set(k, null); shared++; } }
    for (const [k, id] of exact) { const t = tidyId(k); if (!loose.has(t)) loose.set(t, id); else if (loose.get(t) !== id) { if (loose.get(t)) clash++; clash++; loose.set(t, null); } }
    const to = v => { const k = rawId(v); return k === null ? null : exact.has(k) ? exact.get(k) : tidy && isIdText(k) ? loose.get(tidyId(k)) || null : null; };
    return { to, tidied: v => { const k = rawId(v); return isIdText(k) && !exact.has(k) && !!loose.get(tidyId(k)); }, shared, clash, known: new Set([...exact.values()].filter(Boolean)) };
  }
  /* What the data map says about a join: how many rows find a record, how many only after tidying, and whether each record has one row */
  function joinStats(tables, map, j) {
    const main = tables.find(t => t.key === map.main), t = tables.find(t => t.key === j.table), L = linker(main, map, j), kj = t.cols.indexOf(j.key), per = new Map(); let hit = 0, tid = 0, filled = 0;
    for (const r of t.rows) { const v = r[kj]; if (rawId(v) !== null) filled++; const id = L.to(v); if (id === null) continue; hit++; if (L.tidied(v)) tid++; per.set(id, (per.get(id) || 0) + 1); }
    const keys = new Set(t.rows.map(r => rawId(r[kj])).filter(k => k !== null));
    return Object.assign(j, { match: t.rows.length ? hit / t.rows.length : 0, tidied: tid, shared: L.shared, clash: L.clash, one: per.size ? hit / per.size < 1.05 : filled / Math.max(1, keys.size) < 1.05, names: j.by === 'name' ? keys.size : undefined, approved: j.by === 'name' ? [...keys].filter(k => L.to(k)).length : undefined });
  }
  /* Columns of the main table that could identify a record in another system */
  const mainKeys = (main, map) => main.profile.filter(c => c.name === map.id || (c.name !== map.name && c.name !== map.owner && !['date', 'yesno', 'empty', 'longtext'].includes(c.type) && /(^|_|\b)(id|ref|code|no|number|key|crn)$/i.test(c.name) && c.distinct > 0.8 * (c.n - c.blanks))).map(c => c.name);
  /* Best shared ID between the main table and another one */
  function bestId(main, map, t, only) {
    let best = null; const some = t.rows.length > 400 ? t.rows.filter((_, i) => i % Math.ceil(t.rows.length / 400) === 0) : t.rows;
    for (const m of only ? [only] : mainKeys(main, map)) { const L = linker(main, map, { main: m }), own = m === map.id; for (let j = 0; j < t.cols.length; j++) { const c = t.profile[j]; if (['date', 'yesno', 'empty', 'longtext'].includes(c.type) || (!own && c.type === 'number' && !/(id|ref|code|no|number|key)$/i.test(c.name))) continue; const v = some.map(r => r[j]).filter(v => !isBlank(v)); if (!v.length) continue; const hit = v.filter(x => L.to(x) !== null).length / v.length; if (!best || hit > best.hit + (own ? 0 : 0.02)) best = { key: c.name, main: m, hit }; } }
    return best;
  }
  /* Best column of names, when there is no shared ID */
  function bestName(main, map, t) {
    if (!map.name) return null; const nj = main.cols.indexOf(map.name), names = new Set(main.rows.map(r => tidyName(r[nj])).filter(Boolean)); let best = null;
    t.profile.forEach((c, j) => { if (['date', 'yesno', 'number', 'empty', 'longtext'].includes(c.type)) return; const v = [...new Set(t.rows.map(r => rawId(r[j])).filter(Boolean))]; if (v.length < 3) return; const hit = v.filter(x => names.has(tidyName(x))).length / v.length; if (!best || hit > best.hit) best = { key: c.name, main: map.name, hit }; });
    return best;
  }
  /* For each name in the other table, the records it might be. Nothing here is used until a person approves it. */
  const NAME_AT = { close: 0.9, possible: 0.78 }, nameCache = new WeakMap();
  function nameMatches(main, map, t, j) {
    const st = [map.id, map.name, j.key, main.rows.length, t.rows.length].join('|'), hit = nameCache.get(t.rows); if (hit && hit.st === st && hit.main === main.rows) return hit.out;
    const ij = main.cols.indexOf(map.id), nj = main.cols.indexOf(map.name), kj = t.cols.indexOf(j.key), recs = new Map(), count = new Map();
    for (const r of main.rows) { const id = rawId(r[ij]); if (id && !recs.has(id) && !isBlank(r[nj])) { const n = tidyName(r[nj]); recs.set(id, { id, name: String(r[nj]).trim(), n, p: pairs(n) }); } }
    for (const r of t.rows) { const v = rawId(r[kj]); if (v) count.set(v, (count.get(v) || 0) + 1); }
    const R = [...recs.values()], out = [...count].map(([v, rows]) => { const n = tidyName(v), p = pairs(n), c = R.map(r => ({ id: r.id, name: r.name, s: r.n === n ? 1 : Math.min(0.99, alike(p, r.p)) })).filter(x => x.s >= 0.6).sort((a, b) => b.s - a.s).slice(0, 5), top = c[0] ? c[0].s : 0, same = c.filter(x => x.s === 1).length; return { v, rows, cands: c, how: same === 1 ? 'same' : same > 1 ? 'several' : top >= NAME_AT.close ? 'close' : top >= NAME_AT.possible ? 'possible' : 'none' }; });
    const ord = { several: 0, possible: 1, close: 2, same: 3, none: 4 }; out.sort((a, b) => ord[a.how] - ord[b.how] || b.rows - a.rows || (a.v < b.v ? -1 : 1)); nameCache.set(t.rows, { st, main: main.rows, out }); return out;
  }

  /* ---------- suggest a data map ---------- */
  const find = (cols, re, types) => (cols.find(c => re.test(c.name) && (!types || types.includes(c.type))) || {}).name || null;
  function suggestMap(tables) { // tables: [{key,name,cols,rows,profile}]
    const score = t => (find(t.profile, /left|churn|cancel|closed|lost|ended|leav|late$/i) ? 4 : 0) + (t.profile[0] && t.profile[0].unique ? 2 : 0) + (find(t.profile, /name/i) ? 1 : 0) + (find(t.profile, /renew|contract/i) ? 2 : 0) + (/client|customer|compan|account|member|subscri/i.test(t.name) ? 2 : 0);
    const main = [...tables].sort((a, b) => score(b) - score(a) || a.rows.length - b.rows.length)[0];
    if (!main) return null;
    const P = main.profile, idc = P.find(c => c.unique && /id|ref|code|no$|number$/i.test(c.name)) || P.find(c => /(^|_)id$/i.test(c.name)) || P.find(c => c.unique);
    const outDate = P.find(c => c.type === 'date' && /left|churn|cancel|closed|lost|ended|leav|end_date/i.test(c.name)), outYes = P.find(c => c.type === 'yesno' && /left|churn|cancel|lost|leav|late|outcome|target/i.test(c.name)) || P.find(c => c.type === 'yesno');
    const map = { main: main.key, id: idc ? idc.name : null, name: find(P.filter(c => c !== idc), /name/i, ['text', 'category', 'id']) || find(P.filter(c => c !== idc && c.type !== 'id'), /^(company|client|customer|account|member)$/i, ['text', 'category']), start: find(P, /start|since|joined|became|created|signed/i, ['date']), term: find(P, /term|contract_months|contract_length|length/i, ['number']), money: find(P, /monthly|month$|mrr/i, ['number']) || find(P.filter(c => !/annual|year|arr$|lifetime|to_date/i.test(c.name)), /fee|revenue|total|amount|price|spend|value/i, ['number']), owner: find(P, /manager|owner|rep$/i),
      outcome: outDate ? { kind: 'date', col: outDate.name } : outYes ? { kind: 'yesno', col: outYes.name, at: find(P, /review|recorded|as_of|snapshot|period|quarter|proposal/i, ['date']) } : { kind: null, col: null }, use: {}, joins: [] };
    for (const c of P) map.use[c.name] = suggestUse(c, map, main);
    for (const t of tables) {
      if (t.key === main.key || !idc) continue;
      const j = suggestJoin(tables, map, t, 0.6, 0.3); if (j) map.joins.push(j);
    }
    return map;
  }
  function suggestJoin(tables, map, t, atId, atName) {
    const main = tables.find(x => x.key === map.main), i = bestId(main, map, t), date = find(t.profile, /opened|issued|created|date|[_ ](on|at)$/i, ['date']) || find(t.profile, /./, ['date']);
    if (i && i.hit > atId) return joinStats(tables, map, { table: t.key, key: i.key, main: i.main, by: 'id', date, on: true });
    const n = bestName(main, map, t); return n && n.hit > atName ? joinStats(tables, map, { table: t.key, key: n.key, main: n.main, by: 'name', links: {}, date, on: true }) : null;
  }
  /* Columns are used, kept for display, or left out. "after" = only filled in once a client has left. */
  function suggestUse(c, map, main) {
    if ([map.id, map.name, map.owner].includes(c.name)) return 'show';
    if (map.outcome.col === c.name || map.outcome.at === c.name || c.name === map.start || c.name === map.term) return 'role';
    if (/reason|leaving|exit|cancel|churn|closed/i.test(c.name)) return 'after';
    if (c.type === 'date' && /renew|next|expires|end/i.test(c.name)) return 'overwritten';
    if (/^status$|stage/i.test(c.name) && c.type !== 'number') return 'after';
    if (c.type === 'longtext' || c.type === 'text' || c.type === 'id' || c.type === 'empty' || (c.unique && (c.type !== 'number' || /(^|[ _])(id|ref|code|no|number|key)$/i.test(c.name)))) return 'show';
    return c.type === 'date' ? 'show' : 'use';
  }

  /* ---------- the recipe: ordered, versioned preparation steps ---------- */
  const label = s => { const x = String(s).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase(); return x.charAt(0).toUpperCase() + x.slice(1); };
  function spellings(table, col) {
    const j = table.cols.indexOf(col), groups = {}, alias = { it: 'technology', tech: 'technology', 'info technology': 'technology', legal: 'law', solicitors: 'law', healthcare: 'health', 'health care': 'health', construct: 'construction', 'food & drink': 'hospitality', hospitalty: 'hospitality' };
    for (const r of table.rows) { const v = r[j]; if (isBlank(v)) continue; const raw = String(v), k0 = raw.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.]$/, ''), k = alias[k0] || k0; (groups[k] = groups[k] || {})[raw] = ((groups[k] || {})[raw] || 0) + 1; }
    const fix = {}; let rows = 0;
    for (const g of Object.values(groups)) { const flat = s => s === s.toUpperCase() || s === s.toLowerCase(), e = Object.entries(g).sort((a, b) => b[1] - a[1] || flat(a[0]) - flat(b[0])); const to = e[0][0].trim(); for (const [raw, n] of e) if (raw !== to) { fix[raw] = to; rows += n; } }
    return { fix, rows };
  }
  function suggestRecipe(tables, map) {
    const T = k => tables.find(t => t.key === k), main = T(map.main), steps = []; let n = 0;
    const add = (group, kind, table, title, why, params, on = true) => steps.push({ id: 's' + (++n), group, kind, table, title, why, params: params || {}, on });
    const used = main.profile.filter(c => map.use[c.name] === 'use');
    if (map.id) {
      const j = main.cols.indexOf(map.id), seen = new Set(); let d = 0; for (const r of main.rows) { const k = String(r[j]).trim(); if (seen.has(k)) d++; seen.add(k); }
      add('clean', 'dedupe', main.key, 'Remove repeated records', d ? `${d} rows repeat an ID already seen. One row is kept for each ID.` : 'No repeats today. It catches any that arrive later.', { count: d });
    }
    const byId = map.joins.filter(j => j.on !== false && j.by !== 'name' && T(j.table));
    if (byId.length) {
      const was = new Map(); let c = 0, clash = 0; for (const j of byId) { const t = T(j.table), L = linker(main, map, j), k = t.cols.indexOf(j.key), mk = j.main || map.id, mi = main.cols.indexOf(mk), ii = main.cols.indexOf(map.id); clash += L.clash; for (const r of t.rows) if (L.tidied(r[k])) { c++; if (was.size < 40 && !was.has(r[k])) { const id = L.to(r[k]), m = main.rows.find(x => rawId(x[ii]) === id); was.set(r[k], rawId(m[mi])); } } }
      add('clean', 'tidyids', main.key, 'Tidy IDs before matching', (c ? `${c.toLocaleString('en-GB')} ${c === 1 ? 'row matches' : 'rows match'} only when capitals, leading zeros, spaces and dashes are ignored.` : 'No differences today. It catches any that arrive later.') + (clash ? ` ${clash} IDs would become the same as another, so those are matched exactly as written.` : ''), { count: c, was: [...was] });
    }
    const dates = tables.flatMap(t => t.profile.filter(c => c.type === 'date').map(c => ({ t, c })));
    if (dates.length) { const bad = dates.reduce((s, x) => s + x.c.bad, 0); add('clean', 'dates', main.key, 'Read dates in every format', `${dates.length} date columns are read as day, month, year.${bad ? ` ${bad} values that are not dates become blank.` : ''}`, { count: bad }); }
    for (const c of used.filter(c => c.type === 'category')) { const s = spellings(main, c.name); if (s.rows) add('clean', 'spellings', main.key, `Tidy spellings in ${label(c.name).toLowerCase()}`, `${Object.keys(s.fix).length} variations merged across ${s.rows} rows.`, { col: c.name, fix: s.fix, suggested: { ...s.fix }, count: s.rows }); }
    const blanky = used.filter(c => c.blanks);
    if (blanky.length) add('clean', 'blanks', main.key, 'Mark blanks as unknown', `${blanky.map(c => label(c.name).toLowerCase()).join(', ')}: a blank stays a blank, and the model learns what a blank means. Nothing is invented.`, { count: blanky.reduce((s, c) => s + c.blanks, 0) });
    for (const j of map.joins) if (j.on !== false) { const t = T(j.table); if (t) add('join', 'join', t.key, `Join ${t.name}`, j.by === 'name' ? (j.approved ? `Matched on ${j.key}, by name. ${j.approved} of ${j.names} names are approved, and only those are used.` : 'Matched by name. Nothing is used until you approve the matches in the data map.') : `${j.main && j.main !== map.id ? `${j.key} is matched to ${j.main}` : `Matched on ${j.key}`}. ${Math.round(j.match * 100)}% of rows have a match. ${!placeable(map, j) ? 'The outcome has no day, so nobody can say which rows came before it. Shown but not used.' : j.date ? 'Only rows dated before each reference date are counted.' : j.one ? 'It has no dates, so past values are not known.' : 'It has no dates and several rows for a record, so it is shown but not used.'}`, { key: j.key, date: j.date }); }
    if (map.start) add('derive', 'tenure', main.key, 'Time since the start', 'Months from the start date to the reference date.', { key: 'tenure', label: `Months since ${/since$/i.test(map.start) ? 'the start' : label(map.start).toLowerCase()}`, unit: 'months' });
    if (map.start && map.term) add('derive', 'renewal', main.key, 'Months to renewal', 'Worked out from the start date and contract length, not from the stored renewal date, which gets overwritten.', { key: 'to_renewal', label: 'Months to renewal', unit: 'months' });
    if (map.money) { const emp = find(main.profile, /employee|staff|headcount|seats/i, ['number']); if (emp) add('derive', 'ratio', main.key, `${label(map.money)} per ${/seat/i.test(emp) ? 'seat' : 'employee'}`, `${label(map.money)} divided by ${label(emp).toLowerCase()}.`, { key: 'fee_ratio', a: map.money, b: emp, label: `${label(map.money)} per ${/seat/i.test(emp) ? 'seat' : 'employee'}`, unit: 'gbp' }); }
    for (const j of map.joins) {
      if (j.on === false || (j.by === 'name' && !j.approved) || !placeable(map, j)) continue; const t = T(j.table); if (!t) continue; const tn = t.name.toLowerCase(), slug = tn.replace(/\W+/g, '_');
      if (!j.date) { // one row for each record and no dates: today's value stands in for the past, and is marked so
        if (j.one) for (const c of t.profile.filter(c => c.name !== j.key && ['category', 'yesno', 'number'].includes(c.type) && !/(^|_)id$/i.test(c.name) && suggestUse(c, { outcome: {} }, t) === 'use').slice(0, 8)) { const l = label(c.name), dup = main.profile.some(m => map.use[m.name] === 'use' && label(m.name) === l); add('derive', 'lookup', t.key, dup ? `${l} (${tn})` : l, `From ${tn}, which has no dates. Today’s value stands in for past dates, so it is marked “past values not known”.`, { key: slug + '_' + c.name, col: c.name, join: j.key, as: c.type === 'category' ? 'cat' : c.type === 'yesno' ? 'yes' : 'num', label: dup ? `${l} (${tn})` : l, unit: 'number', undated: true }); }
        continue;
      }
      const due = find(t.profile, /due/i, ['date']), paid = find(t.profile, /paid/i, ['date']);
      if (due && paid) add('derive', 'late', t.key, `Average days late on ${tn}`, 'Of what fell due, over the 180 days before the reference date.', { key: slug + '_late', due, paid, date: j.date, join: j.key, days: 180, label: `Average days late (${tn})`, unit: 'days' });
      else {
        add('derive', 'count', t.key, `${t.name} in the last 90 days`, 'How many rows are dated in the 90 days before the reference date.', { key: slug + '_90', date: j.date, join: j.key, days: 90, label: `${t.name} in last 90 days`, unit: 'count' });
        add('derive', 'trend', t.key, `Change in ${tn}`, 'The last 90 days compared with the 90 days before.', { key: slug + '_trend', date: j.date, join: j.key, days: 90, label: `Change in ${tn} (90 days)`, unit: 'count' });
      }
      add('derive', 'since', t.key, `Days since last ${tn.replace(/s$/, '')}`, 'Shows who has gone quiet.', { key: slug + '_since', date: j.date, join: j.key, label: `Days since last ${tn.replace(/s$/, '')}`, unit: 'days' }, !(due && paid));
      for (const c of t.profile.filter(c => c.type === 'number' && c.name !== j.key && !/id$/i.test(c.name) && c.distinct > 2).slice(0, 2)) { if (due && paid) continue; const u = /hour/i.test(c.name) ? 'hours' : 'number'; add('derive', 'mean', t.key, `Average ${label(c.name).toLowerCase()} in ${tn}`, `Average over the last 90 days of ${tn}.`, { key: slug + '_' + c.name, col: c.name, date: j.date, join: j.key, days: 90, label: `Average ${label(c.name).toLowerCase()} in ${tn} (90 days)`, unit: u }); }
    }
    const co = main.profile.find(c => /company_n|companies_house|crn|registration/i.test(c.name));
    if (co) add('outside', 'companies', main.key, 'Company age and overdue accounts', 'From the public Companies House register. Nothing is sent until it is on.', { col: co.name }, false);
    return steps;
  }

  /* ---------- Jev, simulated: typed answers about text ---------- */
  const JEV_VERSION = 'jev-1.16.0', JEV_GBP_PER_TOKEN = 0.0336 / 1e6;
  const JEV_TEMPLATES = [
    { key: 'unhappy', name: 'Sounds unhappy', type: 'yesno', instructions: 'Does anybody in this note sound unhappy with the service?', words: ['frustrated', 'unhappy', 'again', 'disappointed', 'unacceptable', 'still broken', 'third time', 'complain', 'slow'] },
    { key: 'topic', name: 'What the note is about', type: 'choice', options: [['Price', ['price', 'cost', 'invoice', 'quote', 'cheaper', 'budget']], ['Service quality', ['slow', 'again', 'still broken', 'frustrated', 'unacceptable', 'third time']], ['Routine request', ['please', 'new starter', 'password', 'set up', 'install']]], instructions: 'What is this note mainly about?' },
    { key: 'urgency', name: 'How urgent it is', type: 'score', instructions: 'How urgent is this note, from 1 (can wait) to 5 (work has stopped)?', words: ['urgent', 'down', 'stopped', 'cannot work', 'today', 'asap'] }];
  const hits = (t, ws) => ws.reduce((s, w) => s + (w && t.includes(w.toLowerCase().trim()) ? 1 : 0), 0);
  function jevAnswer(q, text) {
    const t = String(text || '').toLowerCase(), wobble = (hash32(q.key + t) % 100) / 1000;
    if (q.type === 'choice') { const s = q.options.map(([, w]) => hits(t, w) * 2 + 0.25), tot = s.reduce((a, b) => a + b, 0), i = s.indexOf(Math.max(...s)); return { value: q.options[i][0], p: Math.min(0.99, s[i] / tot + wobble) }; }
    if (q.type === 'score') { const h = hits(t, q.words); return { value: Math.min(5, 1 + h * 2), p: Math.min(0.97, 0.72 + wobble * 2) }; }
    const h = hits(t, q.words); return { value: h ? 1 : 0, p: h ? Math.min(0.98, 0.7 + 0.12 * h + wobble) : 0.04 + wobble };
  }
  const jevTokens = (q, texts) => Math.round(texts.reduce((s, t) => s + String(t || '').length / 4, 0) + texts.length * (q.instructions.length / 4 + 12));

  /* ---------- buildRows: the one pipeline ---------- */
  /* Which days a table can speak for. Before its first row nobody can say "none", and once its rows stopped everybody would seem to have gone quiet, so it is read as of its last day. A silence is a stop when it is longer than 30 days and than twice the longest one before it. After a year without a row the table begins again, so that one wrong date long ago does not make it look older than it is. What is said about a day comes from the rows before it alone. Gives the first day it can speak for and the day it is read as of, which are the same when it cannot say anything */
  function spanOf(all) {
    const d = [...new Set(all)].sort((a, b) => a - b), at = [], taken = E.today(); let first = 0, usual = 0;
    d.forEach((v, i) => { const gap = i ? v - d[i - 1] : 0; if (gap > 365) { first = i; usual = 0; } else usual = Math.max(usual, gap); at.push({ first: d[first], patience: i - first + 1 >= 10 ? Math.max(30, 2 * usual) : 1e9 }); });
    return day => { const until = Math.min(day, taken); let i = -1, hi = d.length; while (hi - i > 1) { const m = (i + hi) >> 1; if (d[m] < until) i = m; else hi = m; } if (i < 0) return [until, until]; const quiet = until - d[i]; return quiet > at[i].patience ? [at[i].first, d[i] + 1] : quiet > 365 ? [until, until] : [at[i].first, until]; };
  }
  /* Without the day of the outcome, nobody can say which rows came before it */
  const placeable = (map, j) => !j.date || map.outcome.kind !== 'yesno' || !!map.outcome.at;
  function indexTables(tables, map, recipe) {
    const T = k => tables.find(t => t.key === k), main = T(map.main), on = recipe.steps.filter(s => s.on), idx = { main, col: {}, child: {}, ids: [], byId: new Map() };
    main.cols.forEach((c, i) => idx.col[c] = i);
    const fixes = on.filter(s => s.kind === 'spellings'), dedupe = on.some(s => s.kind === 'dedupe'), tidy = on.some(s => s.kind === 'tidyids'), idj = idx.col[map.id];
    main.rows.forEach((r0, i) => {
      let r = r0; for (const f of fixes) { const j = idx.col[f.params.col], v = r[j]; if (v !== null && f.params.fix[v] !== undefined) { if (r === r0) r = [...r0]; r[j] = f.params.fix[v]; } }
      const id = map.id ? String(r[idj]).trim() : 'row-' + (i + 1);
      if (idx.byId.has(id)) { if (dedupe) { /* a client who came back has a row for each time: the latest start, and then the most complete */ const old = idx.byId.get(id), when = q => map.start ? toDay(q[idx.col[map.start]]) ?? -1e9 : 0, gap = when(r) - when(old); if (gap > 0 || (!gap && r.filter(isBlank).length < old.filter(isBlank).length)) idx.byId.set(id, r); return; } }
      else idx.ids.push(id);
      idx.byId.set(id, r);
    });
    for (const j of map.joins) {
      const t = T(j.table); if (!t || j.on === false || !on.some(s => s.kind === 'join' && s.table === j.table)) continue;
      const kj = t.cols.indexOf(j.key), dj = j.date ? t.cols.indexOf(j.date) : -1, m = new Map(), L = t.owner ? null : linker(main, map, j, tidy), blanks = r => r.filter(isBlank).length;
      for (const r of t.rows) { const k = t.owner || L.to(r[kj]), d = dj >= 0 ? toDay(r[dj]) : null; /* up to the first day of 1970 is what programs write when they have no day */ if (k === null || (dj >= 0 && !(d > 0))) continue; (m.get(k) || m.set(k, []).get(k)).push([d, r]); }
      for (const a of m.values()) a.sort(dj >= 0 ? (x, y) => x[0] - y[0] : (x, y) => blanks(x[1]) - blanks(y[1]));
      // a record without an ID of its own in that table is unknown until a row turns up, which is not the same as having none
      idx.child[j.table] = { t, rows: m, says: dj >= 0 && !t.owner ? spanOf(t.rows.map(r => toDay(r[dj])).filter(d => d > 0)) : day => [-1e9, day], known: j.by === 'name' ? new Set() : t.owner ? null : L.known };
    }
    return idx;
  }
  function featureList(tables, map, recipe) {
    const main = tables.find(t => t.key === map.main), out = [], live = k => { const j = map.joins.find(x => x.table === k); return k === map.main || (j && j.on !== false && recipe.steps.some(s => s.on && s.kind === 'join' && s.table === k)); };
    for (const c of main.profile || profile(main)) if (map.use[c.name] === 'use' || map.use[c.name] === 'after!') out.push({ key: 'c:' + c.name, col: c.name, label: c.name === map.money ? label(c.name) : label(c.name), kind: c.type === 'category' || c.type === 'text' ? 'cat' : c.type === 'yesno' ? 'yes' : 'num', unit: c.name === map.money ? 'gbp' : 'number', from: main.name });
    for (const s of recipe.steps) {
      if (!s.on || !live(s.table)) continue;
      if (s.kind === 'ratio' && [s.params.a, s.params.b].some(c => ['after', 'overwritten', 'show'].includes(map.use[c]))) continue; // a column that was left out does not come back through a sum
      const j = map.joins.find(j => j.table === s.table); if (j && !placeable(map, j)) continue;
      if (s.group === 'derive') out.push({ key: s.params.key, label: s.params.label, kind: s.params.as || 'num', unit: s.params.unit, step: s, undated: s.params.undated || undefined, from: (tables.find(t => t.key === s.table) || {}).name });
      if (s.kind === 'companies') out.push({ key: 'ch_age', label: 'Company age', kind: 'num', unit: 'years', step: s, from: 'Companies House' }, { key: 'ch_overdue', label: 'Accounts overdue', kind: 'yes', unit: 'yesno', step: s, from: 'Companies House' });
      if (s.group === 'jev') { const q = s.params.q; if (q.type === 'choice') out.push({ key: 'jev_' + q.key, label: q.name, kind: 'cat', unit: 'text', step: s, from: 'Jev' }); else out.push({ key: 'jev_' + q.key, label: q.type === 'yesno' ? `${q.name} (share of notes)` : `${q.name} (average)`, kind: 'num', unit: q.type === 'yesno' ? 'share' : 'number', step: s, from: 'Jev' }); }
    }
    return out;
  }
  function factsFor(idx, map, feats, id, row, asOf) {
    const x = {}, get = c => c ? row[idx.col[c]] : null, start = map.start ? toDay(get(map.start)) : null;
    const kids = (k, from, to) => { const c = idx.child[k]; if (!c) return []; const a = c.rows.get(id) || [], out = []; for (let i = a.length - 1; i >= 0; i--) { const d = a[i][0]; if (d >= to) continue; if (d < from) break; out.push(a[i]); } return out; };
    const typed = (f, v) => f.kind === 'cat' ? (isBlank(v) ? null : String(v).trim()) : f.kind === 'yes' ? (toYes(v) === null ? NaN : toYes(v)) : toNum(v), upTo = k => { const c = idx.child[k]; return c ? c.says(asOf)[1] : asOf; }, unknown = (k, days) => { const c = idx.child[k]; if (!c) return false; const [first, end] = c.says(asOf); /* without an ID a record is matched once a row turns up, such as under its name. That one does later must not show */ return end - days < first || (c.known && !c.known.has(id) && !(c.rows.get(id) || []).some(([d]) => d < end)); };
    for (const f of feats) {
      const p = f.step && f.step.params, end = f.step ? upTo(f.step.table) : asOf;
      if (f.col) { x[f.key] = typed(f, get(f.col)); continue; }
      switch (f.step.kind) {
        case 'tenure': x[f.key] = start === null ? NaN : Math.max(0, (asOf - start) / 30.44); break;
        case 'renewal': { const term = toNum(get(map.term)); if (start === null || !(term > 0)) { x[f.key] = NaN; break; } let k = 1, r = addMonths(start, term); while (r <= asOf && k < 1200) r = addMonths(start, term * ++k); x[f.key] = (r - asOf) / 30.44; break; }
        case 'ratio': { const b = toNum(get(p.b)); x[f.key] = b > 0 ? toNum(get(p.a)) / b : NaN; break; }
        case 'lookup': { const c = idx.child[f.step.table], a = c && c.rows.get(id); x[f.key] = typed(f, a ? a[0][1][c.t.cols.indexOf(p.col)] : null); break; }
        case 'count': x[f.key] = unknown(f.step.table, p.days) ? NaN : kids(f.step.table, end - p.days, end).length; break;
        case 'trend': x[f.key] = unknown(f.step.table, 2 * p.days) ? NaN : kids(f.step.table, end - p.days, end).length - kids(f.step.table, end - 2 * p.days, end - p.days).length; break;
        case 'since': { const c = idx.child[f.step.table], a = (c && c.rows.get(id)) || []; let last = null; for (let i = a.length - 1; i >= 0; i--) if (a[i][0] < end) { last = a[i][0]; break; } x[f.key] = last === null ? NaN : end - last; break; }
        case 'mean': { const c = idx.child[f.step.table], j = c ? c.t.cols.indexOf(p.col) : -1, v = j < 0 ? [] : kids(f.step.table, end - p.days, end).map(r => toNum(r[1][j])).filter(v => !Number.isNaN(v)); x[f.key] = mean(v); break; }
        case 'late': { const c = idx.child[f.step.table]; if (!c) { x[f.key] = NaN; break; } const dj = c.t.cols.indexOf(p.due), pj = c.t.cols.indexOf(p.paid); x[f.key] = mean(kids(f.step.table, end - p.days, end).map(r => { const due = toDay(r[1][dj]); let pd = toDay(r[1][pj]); if (pd === null || pd >= end) pd = end; return due === null || due >= end ? NaN : Math.max(0, pd - due); }).filter(v => !Number.isNaN(v))); break; }
        case 'companies': { const n = get(p.col), h = hash32('ch' + n); x[f.key] = isBlank(n) ? NaN : f.key === 'ch_age' ? 1 + h % 38 : (h % 11 === 0 ? 1 : 0); break; }
        case 'jev': { const c = idx.child[f.step.table], j = c ? c.t.cols.indexOf(p.col) : -1, a = j < 0 ? [] : kids(f.step.table, asOf - 90, asOf).filter(r => !isBlank(r[1][j])).map(r => jevAnswer(p.q, r[1][j])); if (!a.length) { x[f.key] = p.q.type === 'choice' ? null : NaN; break; } if (p.q.type === 'choice') { const m = {}; a.forEach(v => m[v.value] = (m[v.value] || 0) + 1); x[f.key] = Object.entries(m).sort((u, v) => v[1] - u[1])[0][0]; } else x[f.key] = mean(a.map(v => +v.value)); break; }
        default: x[f.key] = NaN;
      }
    }
    return x;
  }
  /* opts: {asOf} for scoring now, or {train:true, now, horizon} for dated training rows with outcomes */
  function buildRows(tables, map, recipe, opts) {
    const idx = opts.idx || indexTables(tables, map, recipe), feats = opts.feats || featureList(tables, map, recipe), rows = [], o = map.outcome, oj = o.col ? idx.col[o.col] : -1;
    const start = r => map.start ? toDay(r[idx.col[map.start]]) : null;
    if (!opts.train) {
      for (const id of opts.ids || idx.ids) { const r = idx.byId.get(id); if (!r) continue; if (!opts.ids) { const s = start(r); if (s !== null && s > opts.asOf) continue; if (o.kind === 'date') { const l = toDay(r[oj]); if (l !== null && l <= opts.asOf) continue; } else if (o.kind === 'yesno' && !opts.all && toYes(r[oj]) === 1) continue; } rows.push({ id, asOf: opts.asOf, x: factsFor(idx, map, feats, id, r, opts.asOf) }); }
      return { idx, feats, rows };
    }
    /* without a start date a record began with its first row in another table. Before it there would be a client who has nothing and never leaves */
    const used = Object.entries(idx.child).filter(([k, c]) => map.joins.find(j => j.table === k).date && feats.some(f => f.step && f.step.table === k)), seen = id => { const d = used.map(([, c]) => c.rows.get(id)).filter(Boolean).map(a => a[0][0]); return d.length ? Math.min(...d) : null; }, began = new Map(idx.ids.map(id => [id, start(idx.byId.get(id)) ?? seen(id)]));
    if (o.kind === 'yesno') { // one row per record, outcome already known
      for (const id of idx.ids) { const r = idx.byId.get(id), y = toYes(r[oj]); if (y === null) continue; const at = o.at ? toDay(r[idx.col[o.at]]) : null; /* recorded, and nobody knows when: it cannot be placed among the others */ if (o.at && (at === null || at > opts.now)) continue; rows.push({ id, asOf: at === null ? opts.now : at, y, x: factsFor(idx, map, feats, id, r, at === null ? opts.now : at) }); }
      return { idx, feats, rows, began, dated: !!o.at, cutoffs: [...new Set(rows.map(r => r.asOf))].sort((a, b) => a - b) };
    }
    /* one in each month, mostly five days earlier in it than the one before, and never past the 27th, which every month has */
    const until = opts.now - opts.horizon, on = i => { const d = new Date(until * 864e5), y = d.getUTCFullYear(), m = d.getUTCMonth() - i; return Date.UTC(y, m, ((y - 1970) * 12 + m) * 22 % 27 + 1) / 864e5; }, cutoffs = []; for (let i = 24; i >= 0; i--) if (on(i) <= until) cutoffs.push(on(i)); cutoffs.splice(0, cutoffs.length - 24);
    for (const c of cutoffs) for (const id of idx.ids) {
      const r = idx.byId.get(id), s = began.get(id), l = toDay(r[oj]);
      if ((s !== null && s > c - 30) || (l !== null && l <= c)) continue;
      rows.push({ id, asOf: c, y: l !== null && l <= c + opts.horizon ? 1 : 0, left: l, x: factsFor(idx, map, feats, id, r, c) });
    }
    return { idx, feats, rows, dated: true, cutoffs, now: opts.now, began };
  }

  /* ---------- number matrix: bins for trees, one column per category value ---------- */
  function encoder(feats, rows) {
    const cols = [];
    for (const f of feats) {
      if (f.kind === 'cat') { const m = {}; rows.forEach(r => { const v = r.x[f.key]; if (v !== null) (m[v] = m[v] || new Set()).add(r.id); }); Object.entries(m).map(([v, who]) => [v, who.size]).sort((a, b) => b[1] - a[1]).slice(0, 8).filter(e => e[1] >= 10).forEach(([v]) => cols.push({ f: f.key, v })); }
      else cols.push({ f: f.key });
    }
    for (const c of cols) {
      const v = rows.map(r => val(c, r.x)).filter(z => !Number.isNaN(z)).sort((a, b) => a - b); c.mean = mean(v) || 0; c.sd = Math.sqrt(mean(v.map(z => (z - c.mean) ** 2))) || 1;
      const cuts = []; if (v.length) for (let i = 1; i < 32; i++) { const q = v[Math.floor(i / 32 * v.length)]; if (q < v[v.length - 1] && (!cuts.length || q > cuts[cuts.length - 1])) cuts.push(q); } c.cuts = cuts;
    }
    return cols;
  }
  const val = (c, x) => { const v = x[c.f]; return c.v !== undefined ? (v === null || v === undefined ? 0 : v === c.v ? 1 : 0) : (v === null || v === undefined ? NaN : v); };
  const bin = (c, v) => { if (Number.isNaN(v)) return 0; let lo = 0, hi = c.cuts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (v <= c.cuts[m]) hi = m; else lo = m + 1; } return lo + 1; };
  const binRow = (cols, x) => { const b = new Uint8Array(cols.length); for (let i = 0; i < cols.length; i++) b[i] = bin(cols[i], val(cols[i], x)); return b; };

  const HG = new Float64Array(34), HH = new Float64Array(34), HN = new Int32Array(34);
  function growTree(C, g, h, idx, o, r) { // histogram tree over binned columns: leaf = sum(g) / (sum(h) + lambda)
    const t = { f: [], t: [], l: [], r: [], v: [], c: [] }, nf = C.length, a = Int32Array.from(idx), buf = new Int32Array(a.length);
    const node = (s, e, depth) => {
      const me = t.f.length, n = e - s; let G = 0, H = 0; for (let q = s; q < e; q++) { G += g[a[q]]; H += h[a[q]]; }
      t.f.push(-1); t.t.push(0); t.l.push(0); t.r.push(0); t.v.push(G / (H + o.lambda) * o.rate); t.c.push(H);
      if (!depth || n < o.leaf * 2) return me;
      let best = 1e-6, bf = -1, bt = 0; const base = G * G / (H + o.lambda), tries = o.mtry >= nf ? null : new Set();
      if (tries) while (tries.size < o.mtry) tries.add(Math.floor(r() * nf));
      for (let f = 0; f < nf; f++) {
        if (tries && !tries.has(f)) continue;
        HG.fill(0); HH.fill(0); HN.fill(0); const col = C[f]; for (let q = s; q < e; q++) { const i = a[q], b = col[i]; HG[b] += g[i]; HH[b] += h[i]; HN[b]++; }
        let gl = 0, hl = 0, nl = 0; for (let b = 0; b < 33; b++) { if (!HN[b]) continue; gl += HG[b]; hl += HH[b]; nl += HN[b]; if (nl < o.leaf) continue; if (n - nl < o.leaf) break; const gain = gl * gl / (hl + o.lambda) + (G - gl) * (G - gl) / (H - hl + o.lambda) - base; if (gain > best) { best = gain; bf = f; bt = b; } }
      }
      if (bf < 0) return me;
      const col = C[bf]; let m = s, k = 0; for (let q = s; q < e; q++) { const i = a[q]; if (col[i] <= bt) a[m++] = i; else buf[k++] = i; } for (let q = 0; q < k; q++) a[m + q] = buf[q];
      t.f[me] = bf; t.t[me] = bt; t.l[me] = node(s, m, depth - 1); t.r[me] = node(m, e, depth - 1); return me;
    };
    node(0, a.length, o.depth); return t;
  }
  const leafOf = (t, b) => { let n = 0; while (t.f[n] >= 0) n = b[t.f[n]] <= t.t[n] ? t.l[n] : t.r[n]; return t.v[n]; };

  const ALGOS = { boost: 'Gradient boosted trees', forest: 'Random forest', logit: 'Logistic regression' };
  const tick = () => new Promise(r => { if (typeof MessageChannel === 'undefined') return setTimeout(r, 0); const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });

  async function fit(algo, feats, rows, seed, onStep) {
    const cols = encoder(feats, rows), y = rows.map(r => r.y), n = rows.length, pos = y.reduce((a, b) => a + b, 0), w = Math.min(12, Math.sqrt((n - pos) / Math.max(1, pos))), r = rng(seed), m = { algo, cols };
    if (algo === 'logit') {
      const X = rows.map(q => cols.map(c => { const v = val(c, q.x); return Number.isNaN(v) ? 0 : Math.max(-4, Math.min(4, (v - c.mean) / c.sd)); })), W = new Float64Array(cols.length); let b = Math.log(pos * w / (n - pos)), lr = 0.5;
      for (let it = 0; it < 160; it++) { const G = new Float64Array(cols.length); let gb = 0, tw = 0; for (let i = 0; i < n; i++) { let z = b; const xi = X[i]; for (let j = 0; j < xi.length; j++) z += W[j] * xi[j]; const ww = y[i] ? w : 1, e = (sig(z) - y[i]) * ww; gb += e; tw += ww; for (let j = 0; j < xi.length; j++) G[j] += e * xi[j]; } b -= lr * gb / tw; for (let j = 0; j < W.length; j++) W[j] -= lr * (G[j] / tw + 0.004 * W[j]); if (it % 40 === 0) { onStep && onStep(it / 160); await tick(); } }
      m.w = [...W]; m.b = b; m.base = b; return m;
    }
    const B = rows.map(q => binRow(cols, q.x)), C = cols.map((_, j) => Uint8Array.from(B, b => b[j])), trees = [];
    if (algo === 'forest') {
      const g = y.map(v => v ? w : 0), h = y.map(v => v ? w : 1), T = 90;
      for (let k = 0; k < T; k++) { const ids = new Array(n); for (let i = 0; i < n; i++) ids[i] = Math.floor(r() * n); trees.push(growTree(C, g, h, ids, { depth: 8, leaf: 12, lambda: 1, rate: 1 / T, mtry: Math.max(2, Math.round(Math.sqrt(cols.length)) + 1) }, r)); if (k % 6 === 0) { onStep && onStep(k / T); await tick(); } }
      m.bias = 0;
    } else {
      const F = new Float64Array(n).fill(Math.log(pos * w / (n - pos))), g = new Float64Array(n), h = new Float64Array(n), T = 90; m.bias = F[0];
      for (let k = 0; k < T; k++) { const ids = []; for (let i = 0; i < n; i++) { const p = sig(F[i]), ww = y[i] ? w : 1; g[i] = (y[i] - p) * ww; h[i] = Math.max(1e-6, p * (1 - p) * ww); if (r() < 0.7) ids.push(i); } const t = growTree(C, g, h, ids, { depth: 3, leaf: 15, lambda: 4, rate: 0.08, mtry: Math.ceil(cols.length * 0.6) }, r); trees.push(t); for (let i = 0; i < n; i++) F[i] += leafOf(t, B[i]); if (k % 6 === 0) { onStep && onStep(k / T); await tick(); } }
    }
    m.trees = trees; m.base = m.bias + trees.reduce((s, t) => s + expect(t), 0); return m;
  }
  const expect = t => { const e = n => t.f[n] < 0 ? t.v[n] : (t.c[t.l[n]] * e(t.l[n]) + t.c[t.r[n]] * e(t.r[n])) / (t.c[t.l[n]] + t.c[t.r[n]]); return e(0); };
  function raw(m, x) {
    if (m.algo === 'logit') { let z = m.b; m.cols.forEach((c, j) => { const v = val(c, x); if (!Number.isNaN(v)) z += m.w[j] * Math.max(-4, Math.min(4, (v - c.mean) / c.sd)); }); return z; }
    const b = binRow(m.cols, x); let z = m.bias; for (const t of m.trees) z += leafOf(t, b); return z;
  }
  function platt(z, y) { // probability calibration: p = sigmoid(a * raw + b)
    const mz = mean(z), sd = Math.sqrt(mean(z.map(v => (v - mz) ** 2))) || 1, u = z.map(v => (v - mz) / sd), pr = mean(y); let a = 1, b = Math.log(Math.max(1e-4, pr) / (1 - Math.min(0.9999, pr)));
    for (let it = 0; it < 60; it++) { let ga = 0, gb = 0, haa = 1e-3, hab = 0, hbb = 1e-6; for (let i = 0; i < u.length; i++) { const p = sig(a * u[i] + b), e = p - y[i], s = p * (1 - p); ga += e * u[i]; gb += e; haa += s * u[i] * u[i]; hab += s * u[i]; hbb += s; } const det = haa * hbb - hab * hab; if (Math.abs(det) < 1e-9) break; const da = (hbb * ga - hab * gb) / det, db = (haa * gb - hab * ga) / det; a -= da; b -= db; if (Math.abs(da) + Math.abs(db) < 1e-6) break; }
    a = Math.max(0.01, a); return { a: a / sd, b: b - a * mz / sd };
  }
  const cal = (m, z) => sig(m.cal.a * z + m.cal.b);
  const score = (m, x) => cal(m, raw(m, x));

  /* ---------- exact tree Shapley values (path dependent), summed back to whole facts ---------- */
  const SD = new Int32Array(1200), SZ = new Float64Array(1200), SO = new Float64Array(1200), SW = new Float64Array(1200); // the path, one slice per level
  function treeShap(t, b, phi) {
    const F = t.f, C = t.c, L_ = t.l, R_ = t.r;
    const go = (n, from, len, at, pz, po, pi) => { // copy the parent's path to `at`, then add this step
      for (let i = 0; i < len; i++) { SD[at + i] = SD[from + i]; SZ[at + i] = SZ[from + i]; SO[at + i] = SO[from + i]; SW[at + i] = SW[from + i]; }
      let l = len; SD[at + l] = pi; SZ[at + l] = pz; SO[at + l] = po; SW[at + l] = l === 0 ? 1 : 0;
      for (let i = l - 1; i >= 0; i--) { SW[at + i + 1] += po * SW[at + i] * (i + 1) / (l + 1); SW[at + i] = pz * SW[at + i] * (l - i) / (l + 1); }
      const f = F[n];
      if (f < 0) { const v = t.v[n]; for (let i = 1; i <= l; i++) { const o = SO[at + i], z = SZ[at + i]; let nx = SW[at + l], tot = 0; if (o !== 0) for (let j = l - 1; j >= 0; j--) { const tmp = nx * (l + 1) / ((j + 1) * o); tot += tmp; nx = SW[at + j] - tmp * z * (l - j) / (l + 1); } else for (let j = l - 1; j >= 0; j--) tot += SW[at + j] / (z * (l - j) / (l + 1)); phi[SD[at + i]] += tot * (o - z) * v; } return; }
      const hot = b[f] <= t.t[n] ? L_[n] : R_[n], cold = hot === L_[n] ? R_[n] : L_[n], cv = C[L_[n]] + C[R_[n]]; let iz = 1, io = 1, k = 0; for (let i = 1; i <= l; i++) if (SD[at + i] === f) { k = i; break; }
      if (k) { const z = iz = SZ[at + k], o = io = SO[at + k]; let nx = SW[at + l]; for (let j = l - 1; j >= 0; j--) if (o !== 0) { const tmp = SW[at + j]; SW[at + j] = nx * (l + 1) / ((j + 1) * o); nx = tmp - SW[at + j] * z * (l - j) / (l + 1); } else SW[at + j] = SW[at + j] * (l + 1) / (z * (l - j)); for (let j = k; j < l; j++) { SD[at + j] = SD[at + j + 1]; SZ[at + j] = SZ[at + j + 1]; SO[at + j] = SO[at + j + 1]; } l--; }
      const next = at + l + 1; go(hot, at, l + 1, next, iz * C[hot] / cv, io, f); go(cold, at, l + 1, next, iz * C[cold] / cv, 0, f);
    };
    go(0, 0, 0, 0, 1, 1, -1);
  }
  function explain(m, x) { // points of probability, adding up exactly from the starting point to this score
    const phi = new Float64Array(m.cols.length);
    if (m.algo === 'logit') m.cols.forEach((c, j) => { const v = val(c, x); phi[j] = Number.isNaN(v) ? 0 : m.w[j] * Math.max(-4, Math.min(4, (v - c.mean) / c.sd)); });
    else { const b = binRow(m.cols, x); for (const t of m.trees) if (t.f[0] >= 0) treeShap(t, b, phi); }
    const by = {}; m.cols.forEach((c, j) => by[c.f] = (by[c.f] || 0) + phi[j]);
    const p = score(m, x), base = cal(m, m.base), sum = Object.values(by).reduce((a, b) => a + b, 0), k = Math.abs(sum) > 1e-9 ? (p - base) / sum : 0;
    return { p, base, parts: Object.entries(by).map(([key, v]) => ({ key, pts: v * k, value: x[key] })).sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts)) };
  }

  /* ---------- honest evaluation ---------- */
  function auc(p, y) { const o = p.map((v, i) => [v, y[i]]).sort((a, b) => a[0] - b[0]); let r = 0, i = 0, pos = 0; while (i < o.length) { let j = i; while (j < o.length && o[j][0] === o[i][0]) j++; const rk = (i + j + 1) / 2; for (let k = i; k < j; k++) if (o[k][1]) { r += rk; pos++; } i = j; } const neg = o.length - pos; return pos && neg ? (r - pos * (pos + 1) / 2) / (pos * neg) : NaN; }
  /* One client appears on many dates, so `ids` says how many different ones there are. Only those are real evidence. */
  function evaluate(p, y, asOf, ids) {
    const n = p.length, pos = y.reduce((a, b) => a + b, 0), o = p.map((v, i) => i).sort((a, b) => p[b] - p[a]), gains = [{ x: 0, y: 0 }]; let hit = 0, ap = 0;
    o.forEach((i, k) => { if (y[i]) { hit++; ap += hit / (k + 1); } if ((k + 1) % Math.max(1, Math.floor(n / 40)) === 0 || k === n - 1) gains.push({ x: (k + 1) / n, y: hit / Math.max(1, pos) }); });
    const bins = []; const asc = [...o].reverse(), size = n / 8; for (let b = 0; b < 8; b++) { const s = asc.slice(Math.round(b * size), Math.round((b + 1) * size)); if (s.length) bins.push({ p: mean(s.map(i => p[i])), a: mean(s.map(i => y[i])), n: s.length }); }
    const rate = pos / n, brier = mean(p.map((v, i) => (v - y[i]) ** 2)), top = Math.max(1, Math.round(n * 0.1)), topHit = o.slice(0, top).filter(i => y[i]).length, many = l => new Set(l.map(i => ids[i])).size, who = many(o.filter(i => y[i])), topWho = many(o.slice(0, top)), all = many(o);
    return { n, pos, who, others: Math.max(1, all - who), topWho, rate, auc: auc(p, y), ap: ap / Math.max(1, pos), brier, brierBase: rate * (1 - rate), gains, bins, top, topHit, lift: topHit / top / rate, p: p.map(v => Math.round(v * 1e4) / 1e4), y, asOf };
  }
  const atThreshold = (e, t) => { let tp = 0, fp = 0, fn = 0, tn = 0; e.p.forEach((v, i) => v >= t ? (e.y[i] ? tp++ : fp++) : (e.y[i] ? fn++ : tn++)); return { tp, fp, fn, tn }; };

  /* ---------- checks before training ---------- */
  const LIMITS = { minOutcomes: 30, goodOutcomes: 100, minRecords: 100, minTestOutcomes: 10, leakAuc: 0.95 };
  function readiness(set, map, tables) {
    const out = [], { rows, feats } = set, ids = new Set(rows.map(r => r.id)), left = new Set(rows.filter(r => r.y).map(r => r.id)), add = (level, key, title, text, fix) => out.push({ level, key, title, text, fix });
    add(ids.size < LIMITS.minRecords ? 'stop' : 'ok', 'records', `${ids.size} records with history`, ids.size < LIMITS.minRecords ? `At least ${LIMITS.minRecords} are needed. Add older records or another source.` : 'Enough to compare records with each other.');
    add(left.size < LIMITS.minOutcomes ? 'stop' : left.size < LIMITS.goodOutcomes ? 'warn' : 'ok', 'outcomes', `${left.size} known “yes” outcomes`, left.size < LIMITS.minOutcomes ? `At least ${LIMITS.minOutcomes} are needed. With fewer, any pattern found would mostly be luck.` : left.size < LIMITS.goodOutcomes ? `Usable, but results are marked low confidence below ${LIMITS.goodOutcomes}.` : 'A solid base to learn from.');
    if (!set.dated) add('warn', 'dates', 'No outcome dates', 'The test uses a random split. A dated outcome gives a more honest test, because it checks the model on later months.');
    else add('ok', 'dates', 'Outcomes are dated', `Tested on the latest months only, after training on earlier ones.`);
    const rate = mean(rows.map(r => r.y)); if (rows.length) add(rate > 0.5 ? 'warn' : 'ok', 'balance', `${(rate * 100).toFixed(1)}% of reference rows are “yes”`, rate < 0.2 ? 'Uneven, as expected. Rare outcomes get more weight in training, and no rows are copied or made up.' : 'Balanced enough to train without special weighting.');
    const { idx } = set, o = map.outcome, others = [...ids].filter(id => !ended(set, map, id)).length, table = k => idx.child[k].t.name;
    if (others < LIMITS.minOutcomes) add('stop', 'others', `${others} records that did not end in “yes”`, `At least ${LIMITS.minOutcomes} are needed. Without them there is nothing to compare with.`);
    const undated = o.kind === 'yesno' && o.at ? idx.ids.filter(id => { const r = idx.byId.get(id); return toYes(r[idx.col[o.col]]) !== null && toDay(r[idx.col[o.at]]) === null; }).length : 0;
    if (undated) add('warn', 'no_day', `${undated} records left out of training`, 'Their outcome is known, but not the day it was recorded.');
    const never = o.kind === 'date' && [...set.began.values()].filter(s => s === null).length; if (never) add('warn', 'no_start', `${never} records with no start`, 'They have no start date and no dated row, so they are learned from for all of the time, as if they had always been there.');
    if (o.col && !idx.ids.some(id => { const r = idx.byId.get(id), v = r[idx.col[o.col]], s = map.start ? toDay(r[idx.col[map.start]]) : null; return (o.kind === 'date' ? !(toDay(v) !== null && toDay(v) <= E.today()) : toYes(v) !== 1) && !(s !== null && s > E.today()); })) add('warn', 'nobody', 'Nobody to score', 'For every record the outcome has happened already, or the start is still to come. Add some that are active now.');
    for (const [k, c] of Object.entries(idx.child)) { const last = c.says(E.today())[1]; if (last < E.today() && feats.some(f => f.step && f.step.table === k)) add('warn', 'stopped', `${table(k)} stops on ${iso(last - 1)}`, 'From then on its facts are as they were on that day, because everybody would seem to have gone quiet. Copy it again, or leave it out.', { join: k }); }
    const leaks = findLeaks(set, map); if (leaks.length) leaks.forEach(l => add(l.level, 'leak', `${l.label} ${l.level === 'stop' ? 'gives' : 'may give'} the answer away`, l.why + (l.level === 'stop' ? ' Training cannot start until it is left out.' : ''), l)); else add('ok', 'leak', 'No fact gives the answer away', 'No single fact predicts the outcome suspiciously well, and nothing dated after the reference date is used.');
    return out;
  }
  const ended = (set, map, id) => { const o = map.outcome, v = set.idx.byId.get(id)[set.idx.col[o.col]]; if (o.kind !== 'date') return toYes(v) === 1; const d = toDay(v); return d !== null && d <= E.today(); };
  /* In what share of pairs one fact by itself puts the "yes" above the "no", whichever way round, and also when each of its values is looked at by itself */
  function alone(kind, rows) {
    const y = rows.map(r => r.y), g = {}, w = {}, blank = v => v === null || v === undefined || Number.isNaN(v), name = v => blank(v) ? '' : String(v);
    rows.forEach(r => (w[name(r.v)] = w[name(r.v)] || new Set()).add(r.id)); const key = r => w[name(r.v)].size >= 10 ? name(r.v) : ' rare', put = (k, r) => { const c = g[k] = g[k] || [0, 0]; c[0] += r.y; c[1]++; };
    rows.forEach(r => { put(key(r), r); put(key(r) + '\u0000' + r.id, r); });
    /* each value stands for how often it ended in "yes" for the other records that have it. With its own answer in it, a long list of rare values would seem to know everything */
    const rate = mean(y), by = auc(rows.map(r => { const all = g[key(r)], own = g[key(r) + '\u0000' + r.id], n = all[1] - own[1]; return n ? (all[0] - own[0]) / n : rate; }), y);
    if (kind === 'cat') return by || 0.5; const s = auc(rows.map(r => blank(r.v) ? -1e9 : r.v), y); return Math.max(by || 0.5, s || 0.5, 1 - (s || 0.5));
  }
  /* The rows say how well a fact works. The last row of each record says how it was kept: a value that was changed when the client left stands in for all the days before the first copy, and row by row that shows little, because most of those rows are a "no" */
  function findLeaks(set, map) {
    const out = [], idx = set.idx, pc = x => Math.round(x * 100) + '%', last = [...new Map(set.rows.map(r => [r.id, r])).values()].map(r => ({ id: r.id, asOf: r.asOf, x: r.x, y: +ended(set, map, r.id) }));
    const cover = (has, some = last) => { const a = [], b = []; for (const r of some) (r.y ? a : b).push(+!!has(r)); return a.length < 5 || b.length < 5 ? null : [mean(a), mean(b), Math.min(a.length, b.length) >= LIMITS.minOutcomes]; }, filled = f => r => r.x[f.key] !== null && !Number.isNaN(r.x[f.key]), lost = new Set(), cols = new Set();
    /* A table that covers clients who stayed but not those who left (or the other way round) gives the answer away by its gaps. With dates, only rows that are gone can: having more of them may be the very reason */
    for (const [k, c] of Object.entries(idx.child)) {
      const j = map.joins.find(j => j.table === k), key = set.feats.find(f => f.step && f.step.table === k); if (!key) continue;
      const recent = r => (c.rows.get(r.id) || []).some(([d]) => d >= r.asOf - 180 && d < r.asOf);
      const got = j.date ? cover(r => r.y ? c.rows.has(r.id) : recent(r), last.filter(r => r.asOf >= Math.max(c.says(r.asOf)[0], set.began.get(r.id) ?? -1e9) + 180)) : cover(r => c.rows.has(r.id)); if (!got) continue;
      const [a, b, plenty] = got, gap = j.date ? b - a : Math.abs(a - b); if (gap <= (plenty ? 0.25 : 0.5)) continue; const level = gap > 0.5 ? 'stop' : 'warn'; if (level === 'stop') lost.add(k);
      out.push({ level, key: key.key, join: k, label: c.t.name, why: `It covers ${pc(a)} of records with a "yes" outcome and ${pc(b)} of the rest, so whether a record is in it shows how things ended.` });
    }
    /* A value that hardly anybody has but those with a "yes", such as a fee that was set to 0 when they left */
    const onlyYes = rows => { const name = v => v === null || v === undefined || Number.isNaN(v) ? '' : String(v), m = {}, share = mean(rows.map(r => r.y)); rows.forEach(r => { const c = m[name(r.v)] = m[name(r.v)] || [0, 0]; c[0] += r.y; c[1]++; }); const held = Object.entries(m).filter(([, [y, n]]) => n - y <= n * (1 - share) / 10 && -n * Math.log(share) >= 14).sort((a, b) => a[1][0] - b[1][0]).pop(); return held && [1, 0].map(y => mean(rows.filter(r => r.y === y).map(r => +(name(r.v) === held[0])))); };
    for (const f of set.feats) {
      const kind = f.step && f.step.kind, p = f.step && f.step.params; if (f.step && (lost.has(f.step.table) || (kind === 'ratio' && (cols.has(p.a) || cols.has(p.b))))) continue;
      const add = (level, why) => { if (f.col && level === 'stop') cols.add(f.col); out.push({ level, key: f.key, col: f.col, step: f.step && f.step.group === 'derive' ? f.key : undefined, label: f.label, why }); }, lookup = kind === 'lookup', tidyLike = a => `On its own it separates the outcomes almost perfectly (${(a * 100).toFixed(0)} out of 100). Real life is rarely that tidy.`;
      const got = f.col || lookup ? cover(filled(f)) : null; if (got) { const [a, b] = got, lo = Math.min(a, b), hi = Math.max(a, b); if (lookup ? hi - lo > 0.5 : hi > 0.6 && lo < 0.05) { add('stop', `Filled in for ${pc(a)} of records with a "yes" outcome and ${pc(b)} of the rest, so ${lookup || a < b ? 'the gaps show how things ended.' : 'it is only recorded afterwards and a live prediction would never have it.'}`); continue; } }
      const child = f.step && f.step.table !== map.main && map.joins.find(j => j.table === f.step.table && j.date) && idx.child[f.step.table];
      if (child) {
        /* before a table began everything is unknown, which says what year it is and nothing about the record */
        const begins = child.says(E.today())[0] + (p.days || 0) * (kind === 'trend' ? 2 : 1), told = set.rows.filter(r => r.asOf >= begins), all = alone(f.kind, told.map(r => ({ id: r.id, y: r.y, v: r.x[f.key] }))); if (all > LIMITS.leakAuc) { add('stop', tidyLike(all)); continue; }
        if (kind !== 'mean' && kind !== 'late') continue;
        /* the rows of those who left may still be there, with what they held taken out. Of each record the row in the middle, because the last one is where an honest sign of leaving would be */
        const each = new Map(); told.forEach(r => (each.get(r.id) || each.set(r.id, []).get(r.id)).push(r)); const middle = [...each].filter(([id]) => ended(set, map, id)).map(([id, a]) => ({ id, y: 1, r: a[a.length >> 1] })), days = middle.map(m => m.r.asOf);
        /* and of the others a row of one of the same days, or a price that went up for everybody would look like a sign */
        [...each].filter(([id]) => !ended(set, map, id)).forEach(([id, a], i) => { const same = days.filter(d => d >= a[0].asOf).sort((u, v) => u - v), r = map.outcome.kind !== 'date' ? a[0] : same.length && a.find(r => r.asOf === same[i * 7919 % same.length]); if (r) middle.push({ id, y: 0, r }); }); middle.forEach(m => m.v = m.r.x[f.key]); const n = middle.filter(r => r.y).length, few = Math.min(n, middle.length - n); if (few < 5) continue;
        const kept = alone(f.kind, middle); if (kept > (few >= LIMITS.minOutcomes ? 0.85 : LIMITS.leakAuc)) add(kept > LIMITS.leakAuc ? 'stop' : 'warn', kept > LIMITS.leakAuc ? tidyLike(kept) : `What its rows hold separates the outcomes well (${(kept * 100).toFixed(0)} out of 100), even long before. It may have been changed after the outcome.`);
        continue;
      }
      /* Many leave when a contract ends, so after so many months, and that is what there is to learn. Only the dates themselves can tell too much */
      const dates = kind === 'tenure' || kind === 'renewal', rows = dates ? 0.5 : alone(f.kind, set.rows.map(r => ({ id: r.id, y: r.y, v: r.x[f.key] }))); if (rows > LIMITS.leakAuc) { add('stop', tidyLike(rows)); continue; }
      if (!f.col && !dates && !['lookup', 'ratio'].includes(kind)) continue; const some = cover(() => 1); if (!some) continue;
      const only = (f.col || lookup) && onlyYes(last.map(r => ({ y: r.y, v: r.x[f.key] }))); if (only) { add(only[0] > 0.6 && only[1] < 0.05 ? 'stop' : 'warn', `${pc(only[0])} of records with a "yes" outcome have one value that ${only[1] ? `only ${pc(only[1])}` : 'none'} of the rest have. It may have been set after the outcome.`); continue; }
      const raw = (c, to) => r => to(idx.byId.get(r.id)[idx.col[c]]), day = v => toDay(v) ?? NaN, values = kind === 'tenure' ? [raw(map.start, day)] : kind === 'renewal' ? [raw(map.start, day), raw(map.term, toNum)] : [r => r.x[f.key]];
      const kept = Math.max(...values.map(v => alone(f.kind, last.map(r => ({ id: r.id, y: r.y, v: v(r) }))))); if (kept > (some[2] ? 0.85 : LIMITS.leakAuc)) add(kept > LIMITS.leakAuc ? 'stop' : 'warn', kept > LIMITS.leakAuc ? tidyLike(kept) : `The value that is held now separates the outcomes well (${(kept * 100).toFixed(0)} out of 100). It may have been changed after the outcome.`);
    }
    return out;
  }
  function splitRows(set, horizon) {
    const { rows, cutoffs, dated } = set;
    if (dated && cutoffs.length >= 6) { let k = Math.max(3, Math.round(cutoffs.length * 0.25)); const tail = c => rows.filter(r => r.asOf >= c && r.y).length; while (k < cutoffs.length / 2 && tail(cutoffs[cutoffs.length - k]) < 25) k++; const from = cutoffs[cutoffs.length - k]; return { kind: 'time', from, to: cutoffs[cutoffs.length - 1], train: rows.filter(r => r.asOf + horizon <= from), test: rows.filter(r => r.asOf >= from), gap: rows.filter(r => r.asOf < from && r.asOf + horizon > from).length }; }
    return { kind: 'random', train: rows.filter(r => hash32('split' + r.id) % 4 !== 0), test: rows.filter(r => hash32('split' + r.id) % 4 === 0), gap: 0 };
  }
  /* Train: earlier months, 3-fold calibration by record, test on later months, then refit on everything. */
  async function train(set, opts) {
    const { feats } = set, say = opts.onProgress || (() => { }), split = splitRows(set, opts.horizon), algos = opts.algos, results = {}, total = algos.length * 4 + 1 + (opts.timing ? 3 : 0); let done = 0;
    for (const a of algos) {
      const z = [], y = [];
      for (let k = 0; k < 3; k++) { const inn = split.train.filter(r => hash32(r.id) % 3 !== k), out = split.train.filter(r => hash32(r.id) % 3 === k); const m = await fit(a, feats, inn, opts.seed + k, s => say((done + s) / total, `${ALGOS[a]}: calibration pass ${k + 1} of 3`)); for (const r of out) { z.push(raw(m, r.x)); y.push(r.y); } done++; if (opts.cancelled && opts.cancelled()) return null; }
      const m = await fit(a, feats, split.train, opts.seed, s => say((done + s) / total, `${ALGOS[a]}: learning from earlier months`)); done++; m.cal = platt(z, y);
      results[a] = { model: m, eval: evaluate(split.test.map(r => score(m, r.x)), split.test.map(r => r.y), split.test.map(r => r.asOf), split.test.map(r => r.id)) };
      if (opts.cancelled && opts.cancelled()) return null;
    }
    const best = algos.slice().sort((a, b) => results[b].eval.ap - results[a].eval.ap)[0], w = results[best];
    const rule = bestRule(feats, split); let final = w.model; if (rule) { rule.good = asGood(rule.score, w.eval, split.test); delete rule.score; }
    if (opts.refit !== false) { final = await fit(best, feats, set.rows, opts.seed, s => say((done + s) / total, 'Refitting the winner on every month')); final.cal = w.model.cal; const zz = set.rows.map(r => raw(final, r.x)); final.cal = shift(final.cal, zz, mean(set.rows.map(r => r.y))); }
    const timing = opts.timing ? await trainTiming(set, best, opts, (s, t) => say((done + 1 + s * 3) / total, t)) : null; if (opts.cancelled && opts.cancelled()) return null;
    say(1, 'Checking the result');
    const samp = split.test.filter((_, i) => i % Math.max(1, Math.floor(split.test.length / 90)) === 0), imp = {}; for (const r of samp) for (const q of explain(final, r.x).parts) imp[q.key] = (imp[q.key] || 0) + Math.abs(q.pts) / samp.length;
    const ref = {}, known = v => v !== null && v !== undefined && !Number.isNaN(v), since = f => { const from = Math.min(...set.rows.filter(r => known(r.x[f.key])).map(r => r.asOf)); return set.rows.filter(r => !(r.asOf < from)); }; // Blank for everybody before its table began, which is no change
    for (const f of feats) if (f.kind !== 'cat') { const c = final.cols.find(c => c.f === f.key); ref[f.key] = { cuts: c ? c.cuts : [], h: hist(c, since(f).map(r => r.x[f.key])) }; } else { const g = {}; set.rows.forEach(r => g[r.x[f.key]] = (g[r.x[f.key]] || 0) + 1 / set.rows.length); ref[f.key] = { cat: g }; }
    for (const f of feats) ref[f.key].who = new Set(since(f).map(r => r.id)).size;
    return { algo: best, model: final, timing, groups: byGroup(feats, split.train, split.test, split.test.map(r => score(w.model, r.x))), eval: w.eval, all: algos.map(a => ({ algo: a, auc: results[a].eval.auc, ap: results[a].eval.ap, brier: results[a].eval.brier, lift: results[a].eval.lift, topHit: results[a].eval.topHit })), rule, split: { kind: split.kind, from: split.from, to: split.to, train: split.train.length, test: split.test.length, gap: split.gap }, importance: Object.entries(imp).map(([key, v]) => ({ key, v })).sort((a, b) => b.v - a.v), ref, feats, rows: set.rows.length, outcomes: new Set(set.rows.filter(r => r.y).map(r => r.id)).size, records: new Set(set.rows.map(r => r.id)).size };
  }
  /* ---------- when: the same method asked about other windows, each tested on later months of its own ---------- */
  const TIMES = [30, 60, 90, 180];
  async function trainTiming(set, algo, opts, say) {
    if (!set.now || !set.rows.length || set.rows[0].left === undefined) return null;
    const out = {}, todo = TIMES.filter(h => h !== opts.horizon); let k = 0;
    for (const h of todo) {
      say(k / todo.length, `Learning when: within ${h} days`);
      const rows = set.rows.filter(r => r.asOf + h <= set.now).map(r => ({ ...r, y: r.left !== null && r.left <= r.asOf + h ? 1 : 0 })), sp = splitRows({ rows, cutoffs: [...new Set(rows.map(r => r.asOf))].sort((a, b) => a - b), dated: true }, h), who = new Set(sp.train.filter(r => r.y).map(r => r.id)).size; k++;
      if (sp.kind !== 'time' || who < LIMITS.minOutcomes || new Set(sp.test.filter(r => r.y).map(r => r.id)).size < LIMITS.minTestOutcomes) continue;
      const inn = sp.train.filter(r => hash32(r.id) % 3), held = sp.train.filter(r => hash32(r.id) % 3 === 0), c = await fit(algo, set.feats, inn, opts.seed + h), m = await fit(algo, set.feats, sp.train, opts.seed + h); m.cal = platt(held.map(r => raw(c, r.x)), held.map(r => r.y));
      const p = sp.test.map(r => score(m, r.x)), y = sp.test.map(r => r.y), cuts = byDate(p, y, sp.test.map(r => r.asOf)), final = await fit(algo, set.feats, rows, opts.seed + h); final.cal = shift(m.cal, rows.map(r => raw(final, r.x)), mean(rows.map(r => r.y)));
      out[h] = { model: final, n: p.length, pos: y.reduce((a, b) => a + b, 0), exp: p.reduce((a, b) => a + b, 0), auc: auc(p, y), cuts }; if (opts.cancelled && opts.cancelled()) return null;
    }
    return out;
  }
  const byDate = (p, y, d) => [...new Set(d)].sort((a, b) => a - b).map(t => { let n = 0, exp = 0, act = 0; d.forEach((x, i) => { if (x === t) { n++; exp += p[i]; act += y[i]; } }); return { asOf: t, n, exp, act }; });
  /* Chance of leaving within each window. The question's own window is always the main score, and a longer window can never be less likely than a shorter one. */
  function chances(tr, horizon, x, p) {
    if (!tr.timing) return null; const has = TIMES.filter(h => h === horizon || tr.timing[h]), at = has.indexOf(horizon), o = {}; if (has.length < 2 || at < 0) return null; o[horizon] = p;
    for (let i = at - 1; i >= 0; i--) o[has[i]] = Math.min(score(tr.timing[has[i]].model, x), o[has[i + 1]]); for (let i = at + 1; i < has.length; i++) o[has[i]] = Math.max(score(tr.timing[has[i]].model, x), o[has[i - 1]]); return o;
  }
  /* Chance of having left by any day, joining the windows up smoothly */
  function by(t, ch) { const K = Object.keys(ch).map(Number).sort((a, b) => a - b), H = v => -Math.log(1 - Math.min(0.9999, v)); let d0 = 0, h0 = 0; for (const k of K) { const h1 = H(ch[k]); if (t <= k) return 1 - Math.exp(-(h0 + (h1 - h0) * (t - d0) / (k - d0))); d0 = k; h0 = h1; } return 1 - Math.exp(-h0); }
  /* How far past forecasts missed, beyond plain luck, as a share of the number expected. Never under 10%.
     `wide` is how far to go to each side for it. Windows of 180 days that begin a month apart share most of who left, so six of them
     say little more than one, and the range has to be wider (Student's t). */
  const FEW = [[0, 1.28], [1 / 12, 1.356], [1 / 6, 1.44], [1 / 4, 1.533], [1 / 3, 1.638], [1 / 2, 1.886], [1, 3.078]];
  function missBy(cuts, days) {
    const c = cuts.filter(c => c.exp >= 3); if (!c.length) return { miss: 0.1, wide: 0.128 };
    const miss = Math.sqrt(Math.max(0, mean(c.map(c => ((c.act - c.exp) ** 2 - c.exp) / c.exp ** 2)))), at = c.map(c => c.asOf), v = 1 / Math.min(c.length, (Math.max(...at) - Math.min(...at)) / days + 1), i = FEW.findIndex((p, i) => i && v <= p[0]), [x0, y0] = FEW[i - 1], [x1, y1] = FEW[i];
    return { miss: Math.max(0.1, miss), wide: Math.max(0.128, miss * (y0 + (y1 - y0) * (v - x0) / (x1 - x0))) };
  }
  /* list: [{money, ch}], timing: how each window did. The range covers luck and past misses, and holds 8 times in 10. A month alone is
     further out than half a year, in which good and bad months meet, so each month uses the shortest window that reaches it. */
  function forecast(list, timing, months = 6) {
    const total = list.reduce((s, c) => s + c.money, 0), days = Object.keys(timing).map(Number).sort((a, b) => a - b), miss = days.map(d => missBy(timing[d].cuts, d)), out = [{ m: 0, exp: total, lo: total, hi: total, lost: 0, n: 0 }];
    for (let m = 1; m <= months; m++) { let lost = 0, v = 0, n = 0; for (const c of list) { const p = by(m * 30, c.ch); lost += c.money * p; v += c.money ** 2 * p * (1 - p); n += p; } const w = miss[Math.max(0, days.findIndex(d => d >= m * 30))].wide, e = Math.sqrt(1.28 ** 2 * v + (w * lost) ** 2); out.push({ m, exp: total - lost, lo: Math.max(0, total - lost - e), hi: Math.min(total, total - lost + e), lost, n }); }
    return { months: out, total, miss: miss[miss.length - 1].miss };
  }

  /* ---------- did contact help? each contacted record against similar ones nobody contacted ----------
     Both are checked on the same day, two weeks after the contact, and followed from there. Everyone compared was still a client on that day,
     and whoever had not been contacted by then counts as not contacted, even if somebody called them later. Leaving out the ones called later
     would quietly remove clients who had stayed, and make the contact look better than it was. The product also leaves out, on both sides,
     whoever may already have been known to be leaving by the copies of that time. There is only one copy here, so `leaving` stays at none. */
  const IMPACT = { minContacted: 30, minLeft: 10, near: 0.35, each: 3, stale: 45, settle: 14 }, lg = p => Math.log(Math.max(1e-4, p) / (1 - Math.min(0.9999, p)));
  function impact(acts, hist, left, horizon, now) {
    const skip = { early: 0, unscored: 0, gone: 0, leaving: 0, alone: 0, repeat: 0 }, by = new Map(), runs = new Map(), used = {}, out = [];
    for (const a of acts) (by.get(a.id) || by.set(a.id, []).get(a.id)).push(a.at);
    for (const id in hist) for (const h of hist[id]) (runs.get(h.asOf) || runs.set(h.asOf, []).get(h.asOf)).push({ id, p: h.p, v: h.v });
    const dates = [...runs.keys()].sort((a, b) => b - a), gone = (id, d) => { const l = left.get(id); return l !== null && l !== undefined && l <= d; };
    for (const a of [...acts].sort((x, y) => x.at - y.at)) {
      if (used[a.id] !== undefined && a.at - used[a.id] < horizon) { skip.repeat++; continue; } used[a.id] = a.at;
      if (a.at + IMPACT.settle + horizon > now) { skip.early++; continue; }
      const from = a.at + IMPACT.settle, run = dates.find(d => d <= a.at && a.at - d <= IMPACT.stale), pool = run === undefined ? [] : runs.get(run), me = pool.find(x => x.id === a.id); if (!me) { skip.unscored++; continue; } if (gone(a.id, from)) { skip.gone++; continue; }
      // scored in the same run by the same version, still a client on the check day, and not contacted by then
      const sim = pool.filter(x => x.id !== a.id && x.v === me.v && !gone(x.id, from) && Math.abs(lg(x.p) - lg(me.p)) <= IMPACT.near && !(by.get(x.id) || []).some(d => d > a.at - horizon && d <= from)).sort((x, y) => Math.abs(lg(x.p) - lg(me.p)) - Math.abs(lg(y.p) - lg(me.p))).slice(0, IMPACT.each);
      if (!sim.length) { skip.alone++; continue; }
      out.push({ ...a, p: me.p, y: +gone(a.id, from + horizon), cp: mean(sim.map(x => x.p)), cy: mean(sim.map(x => +gone(x.id, from + horizon))), sim: sim.map(x => ({ id: x.id, p: x.p, y: +gone(x.id, from + horizon) })) });
    }
    return { rows: out, skip };
  }
  /* With several answers side by side, the ranges are wide enough for all of them to be right together 19 times in 20. */
  function effect(rows, answers = 1) {
    const n = rows.length; if (!n) return { n: 0, verdict: 'few' };
    // A similar one with a slightly smaller chance counts for a little more, or calling the riskiest first would look as if it made them leave
    const S = rows.flatMap(r => r.sim.map(x => ({ id: x.id, y: x.y, w: Math.max(1e-4, r.p) / Math.max(1e-4, x.p) / r.sim.length / n }))), sum = (l, f) => l.reduce((s, x) => s + f(x), 0), t = mean(rows.map(r => r.y)), found = sum(S, x => x.w * x.y), c = Math.min(1, found), all = sum(S, x => x.w);
    // One client can stand beside many contacts, so what it adds is taken together. One more on each side, or nobody leaving would seem certain
    const part = {}, add = (id, v) => { part[id] = (part[id] || 0) + v; }; rows.forEach(r => add(r.id, (t - r.y) / n)); S.forEach(x => add(x.id, (x.y - found / all) * x.w));
    const wide = quantile(1 - 0.025 / answers) * Math.sqrt(sum(Object.values(part), v => v * v) + 1 / n ** 2 + sum(S, x => x.w ** 2) / n), lo = Math.max(-1, c - t - wide), hi = Math.min(1, c - t + wide), few = n < IMPACT.minContacted || (t + c) * n < IMPACT.minLeft - 1e-9; return { n, left: rows.reduce((s, r) => s + r.y, 0), t, c, before: mean(rows.map(r => r.p)), cBefore: mean(rows.map(r => r.cp)), diff: c - t, lo, hi, verdict: few ? 'few' : lo > 0 ? 'helped' : hi < 0 ? 'worse' : 'unclear' };
  }

  const shift = (c, z, rate) => { let lo = -8, hi = 8; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; mean(z.map(v => sig(c.a * v + c.b + m))) > rate ? hi = m : lo = m; } return { a: c.a, b: c.b + Math.max(-1.5, Math.min(1.5, lo)) }; };
  /* Whether the rule does as well: the leavers that only one of the two finds, taken together for each record, are within what luck gives */
  function asGood(score, e, test) {
    const tenth = l => new Set(l.map((_, i) => i).sort((a, b) => l[b] - l[a]).slice(0, e.top)), a = tenth(e.p), b = tenth(score), by = {}; test.forEach((r, i) => { if (r.y) by[r.id] = (by[r.id] || 0) + a.has(i) - b.has(i); }); const d = Object.values(by);
    return e.auc < 0.58 || d.reduce((s, v) => s + v, 0) <= 1.28 * Math.sqrt(d.reduce((s, v) => s + v * v, 0));
  }
  /* ---------- for whom is it less good (FR-172)? Every group of a few facts, on the test rows ----------
     Does it rank a pair as well there as in the other groups of the fact, and did as many leave as it said, once what is
     wrong for everybody alike is taken off? A record is in the test for many dates, so its rows are added up first. */
  const GROUPS = { facts: 12, each: 10, records: 10, luck: 0.05, worse: 0.1, off: 0.25 };
  function groupsOf(feats, train, test) {
    const out = [], timeOrSize = f => f.key === 'tenure' || (f.unit === 'gbp' && f.col), who = L => new Set(L.map(r => r.id)).size, blank = v => v === null || v === undefined || Number.isNaN(v);
    for (const f of [...feats].sort((a, b) => !!timeOrSize(b) - !!timeOrSize(a))) {
      const L = []; let cuts;
      if (timeOrSize(f)) { const seen = train.map(r => r.x[f.key]).filter(v => !blank(v)).sort((a, b) => a - b); cuts = f.key === 'tenure' ? [12, 36] : [...new Set([0.2, 0.8].map(q => +seen[Math.floor(q * (seen.length - 1))]?.toPrecision(2)))]; if (cuts.length && !cuts.some(Number.isNaN)) [null, ...cuts].forEach((low, i) => { const high = cuts[i] ?? null; L.push({ value: null, low, high, in: v => !blank(v) && (low === null || v >= low) && (high === null || v < high) }); }); }
      else if (f.kind === 'cat') { const by = {}; train.forEach(r => { const v = r.x[f.key]; if (!blank(v)) (by[v] = by[v] || new Set()).add(r.id); }); Object.entries(by).filter(([, s]) => s.size >= GROUPS.records).sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : 1)).slice(0, GROUPS.each).forEach(([value]) => L.push({ value, low: null, high: null, in: v => String(v) === value })); }
      else if (f.kind === 'yes') [['Yes', 1], ['No', 0]].forEach(([value, n]) => L.push({ value, low: null, high: null, in: v => !blank(v) && +v === n }));
      else continue;
      L.push({ value: null, low: null, high: null, in: blank });
      const kept = L.map(g => ({ ...g, key: f.key, label: f.label, unit: f.unit, at: test.flatMap((r, i) => g.in(r.x[f.key]) ? [i] : []) })).filter(g => who(g.at.map(i => test[i])) >= GROUPS.records); if (kept.length > 1) out.push(kept);
    }
    return out.slice(0, GROUPS.facts);
  }
  const tail = z => { const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + x / 2), e = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))) / 2; return z >= 0 ? e : 1 - e; }; // of the normal distribution
  const byLuck = (gap, doubt, n) => { if (!doubt) return 1; const t = gap / doubt, d = n - 1; return tail(Math.sign(t) * (8 * d + 1) / (8 * d + 3) * Math.sqrt(d * Math.log1p(t * t / d))); }; // Student's distribution, by Wallace's formula
  const squares = m => { let s = 0; for (const v of m.values()) s += v * v; return s; }, addTo = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
  function byGroup(feats, train, test, p) {
    const y = test.map(r => r.y), who = L => new Set(L.map(i => test[i].id)).size, all = y.map((_, i) => i), order = [...all].sort((a, b) => p[b] - p[a]), top = Math.max(1, Math.round(p.length * 0.1)), first = new Set(order.slice(0, top)), leavers = all.filter(i => y[i]), per = who(leavers) / Math.max(1, leavers.length);
    // Chances put right for everybody together: a shift, and whether high ones are too high
    const x = p.map(v => { const h = Math.min(1 - 1e-6, Math.max(1e-6, v)); return Math.log(h / (1 - h)); }), solve = (w, g0, g1) => { let a = 1e-9, b = 0, c = 1e-9; w.forEach((v, i) => { a += v; b += v * x[i]; c += v * x[i] * x[i]; }); const d = a * c - b * b; return [(c * g0 - b * g1) / d, (a * g1 - b * g0) / d]; }, both = v => v.reduce((s, q, i) => [s[0] + q, s[1] + q * x[i]], [0, 0]);
    let b0 = 0, b1 = 1, over, w; const put = () => { const q = x.map(v => sig(b0 + b1 * v)); over = q.map((v, i) => y[i] - v); w = q.map(v => v * (1 - v)); }, loss = (c0, c1) => x.reduce((s, v, i) => { const t = c0 + c1 * v; return s + Math.max(t, 0) + Math.log1p(Math.exp(-Math.abs(t))) - (y[i] ? t : 0); }, 0); let now = loss(0, 1); for (let k = 0; k < 50; k++) { put(); let [d0, d1] = solve(w, ...both(over)), then; while ((then = loss(b0 + d0, b1 + d1)) > now && Math.max(Math.abs(d0), Math.abs(d1)) > 1e-9) { d0 /= 2; d1 /= 2; } b0 += d0; b1 += d1; const less = now - then; now = then; if (less < 1e-10 * Math.abs(now)) break; } put();
    const total = new Map(); over.forEach((v, i) => addTo(total, test[i].id, v)); const moreLuck = squares(total) / (w.reduce((a, b) => a + b, 0) + 1e-9);
    const ranked = L => { const yes = L.filter(i => y[i]), no = L.filter(i => !y[i]), left = who(yes); if (Math.min(left, who(no)) < LIMITS.minTestOutcomes) return null; const below = (v, S) => { const at = up => { let lo = 0, hi = S.length; while (lo < hi) { const m = (lo + hi) >> 1; (up ? S[m] <= v : S[m] < v) ? lo = m + 1 : hi = m; } return lo; }; return (at(0) + at(1)) / 2 / S.length; }, sorted = l => l.map(i => p[i]).sort((a, b) => a - b), Y = sorted(yes), N = sorted(no), up = yes.map(i => below(p[i], N)), auc = mean(up), m = new Map(); yes.forEach((i, k) => addTo(m, test[i].id, (up[k] - auc) / yes.length)); no.forEach(i => addTo(m, test[i].id, (1 - below(p[i], Y) - auc) / no.length)); return { auc, yes: yes.length, left, m, doubt: squares(m) }; };
    const out = [], looks = [];
    for (const G of groupsOf(feats, train, test)) {
      const R = G.map(g => ranked(g.at));
      G.forEach((g, k) => {
        const { at, in: _, ...said } = g, o = R[k], others = R.filter((r, j) => r && j !== k), yes = at.filter(i => y[i]).length, left = who(at.filter(i => y[i])), exp = at.reduce((s, i) => s + p[i], 0), likely = Math.max(left, exp * per), n = looks.length, me = out.length; let beside = null;
        if (o && others.length) { const sum = others.reduce((s, r) => s + r.yes, 0), m = new Map(); o.m.forEach((v, id) => addTo(m, id, -v)); others.forEach(r => r.m.forEach((v, id) => addTo(m, id, v * r.yes / sum))); beside = others.reduce((s, r) => s + r.auc * r.yes / sum, 0); const gap = beside - o.auc, every = [o, ...others], usual = every.reduce((s, r) => s + r.doubt * r.left ** 2, 0) / every.reduce((s, r) => s + r.left, 0), part = every.map((r, j) => (j ? r.yes / sum : 1) ** 2 * Math.max(r.doubt, usual / r.left)), extra = every.reduce((s, r, j) => s + part[j] - (j ? r.yes / sum : 1) ** 2 * r.doubt, 0), records = part.reduce((a, b) => a + b, 0) ** 2 / part.reduce((s, v, j) => s + v * v / (every[j].left - 1), 0) + 1; looks.push({ me, what: 'order', luck: byLuck(gap, Math.sqrt(squares(m) + extra), records), matters: gap >= GROUPS.worse }); }
        if (likely >= LIMITS.minTestOutcomes) { const here = new Array(p.length).fill(0); at.forEach(i => here[i] = 1); const [c0, c1] = solve(w, ...both(here.map((h, i) => h * w[i]))), own = here.map((h, i) => h - c0 - c1 * x[i]), m = new Map(); own.forEach((v, i) => addTo(m, test[i].id, v * over[i])); const more = at.reduce((s, i) => s + over[i], 0), doubt = Math.max(squares(m), moreLuck * own.reduce((s, v, i) => s + w[i] * v * v, 0)); looks.push({ me, what: more > 0 ? 'more' : 'fewer', luck: 2 * byLuck(Math.abs(more), Math.sqrt(doubt), likely), matters: [exp, yes - more].every(v => Math.sign(more) * (yes - v) >= GROUPS.off * v) }); }
        out.push({ ...said, n: at.length, who: who(at), pos: yes, left, exp: Math.round(exp), others: beside, found: at.filter(i => y[i] && first.has(i)).length, auc: o && o.auc, enough: looks.length > n, finds: [] });
      });
    }
    // Many groups are looked at together, so the more there are, the clearer each has to be (Holm's rule)
    looks.sort((a, b) => a.luck - b.luck); let place = 0; for (let i = 0; i < looks.length && looks[i].luck <= GROUPS.luck / (looks.length - i); i++) if (looks[i].matters) { const g = out[looks[i].me]; g.finds.push(looks[i].what); g.place = g.place || ++place; }
    return out;
  }
  function bestRule(feats, split) { // the best "sort by one column" rule, chosen on training rows, judged on test rows
    let b = null; for (const f of feats) { for (const v of f.kind === 'cat' ? [...new Set(split.train.map(r => r.x[f.key]))].filter(v => v) : [null]) { const g = r => v ? +(r.x[f.key] === v) : Number.isNaN(r.x[f.key]) ? -1e6 : r.x[f.key]; let a = auc(split.train.map(g), split.train.map(r => r.y)), s = 1; if (a < 0.5) { a = 1 - a; s = -1; } if (!b || a > b.a) b = { a, f, s, g, v }; } }
    if (!b) return null; const e = evaluate(split.test.map(r => b.s * b.g(r)), split.test.map(r => r.y), null, split.test.map(r => r.id)); return { key: b.f.key, label: b.f.label, value: b.v, score: split.test.map(r => b.s * b.g(r)), dir: b.s > 0 ? 'highest' : 'lowest', topHit: e.topHit, auc: e.auc, gains: e.gains };
  }
  /* ---------- drift: population stability index ---------- */
  const hist = (c, vals) => { const h = new Array(8).fill(0), cuts = c ? c.cuts : [], pick = [1, 2, 3, 4, 5, 6].map(i => cuts[Math.floor(i / 7 * cuts.length)]).filter((v, i, a) => v !== undefined && a.indexOf(v) === i); vals.forEach(v => { if (v === null || v === undefined || Number.isNaN(v)) h[7]++; else { let i = 0; while (i < pick.length && v > pick[i]) i++; h[i]++; } }); return h.map(v => v / Math.max(1, vals.length)); };
  const quantile = p => { const t = Math.sqrt(-2 * Math.log(1 - p)); return t - (2.515517 + 0.802853 * t + 0.010328 * t * t) / (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t ** 3); }; // of the normal distribution, for p over a half
  function drift(tr, rows) {
    return tr.feats.map(f => { const r = tr.ref[f.key]; if (!r) return null; let a, b; if (r.cat) { const g = {}; rows.forEach(q => g[q.x[f.key]] = (g[q.x[f.key]] || 0) + 1 / rows.length); const ks = [...new Set([...Object.keys(r.cat), ...Object.keys(g)])]; a = ks.map(k => r.cat[k] || 0); b = ks.map(k => g[k] || 0); } else { const c = tr.model.cols.find(c => c.f === f.key); a = r.h; b = hist(c, rows.map(q => q.x[f.key])); } // Few clients never have quite the same shares, even when nothing changed. One false alarm in 100 months, over all the facts
      const g = a.length - 1, z = quantile(1 - 0.01 / tr.feats.length), luck = g * (1 - 2 / (9 * g) + z * Math.sqrt(2 / (9 * g))) ** 3, apart = rows.length * r.who / (rows.length + r.who) * a.reduce((s, p, i) => { const e = Math.max(p, 0.005); return s + (Math.max(b[i], 0.005) - e) ** 2 / e; }, 0);
      return { key: f.key, label: f.label, luck: apart < luck, psi: a.reduce((s, p, i) => { const e = Math.max(p, 0.005), q = Math.max(b[i], 0.005); return s + (q - e) * Math.log(q / e); }, 0) }; }).filter(Boolean).sort((x, y) => y.psi - x.psi);
  }

  /* ---------- SHA-256, used for content hashes and the audit chain ---------- */
  const K = []; { let n = 2, c = 0; const isP = x => { for (let i = 2; i * i <= x; i++) if (x % i === 0) return false; return true; }; while (c < 64) { if (isP(n)) { K.push((Math.pow(n, 1 / 3) % 1) * 4294967296 | 0); c++; } n++; } }
  function sha256(s) {
    const b = new TextEncoder().encode(s), l = b.length, N = ((l + 8) >> 6) + 1, w = new Uint32Array(N * 16); for (let i = 0; i < l; i++) w[i >> 2] |= b[i] << (24 - (i % 4) * 8); w[l >> 2] |= 0x80 << (24 - (l % 4) * 8); w[N * 16 - 1] = l * 8;
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], W = new Int32Array(64), rr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let i = 0; i < N; i++) { for (let t = 0; t < 64; t++) W[t] = t < 16 ? w[i * 16 + t] : (rr(W[t - 2], 17) ^ rr(W[t - 2], 19) ^ (W[t - 2] >>> 10)) + W[t - 7] + (rr(W[t - 15], 7) ^ rr(W[t - 15], 18) ^ (W[t - 15] >>> 3)) + W[t - 16] | 0; let [a, c, d, e, f, g, h, k] = H; for (let t = 0; t < 64; t++) { const t1 = k + (rr(f, 6) ^ rr(f, 11) ^ rr(f, 25)) + ((f & g) ^ (~f & h)) + K[t] + W[t] | 0, t2 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & c) ^ (a & d) ^ (c & d)) | 0; k = h; h = g; g = f; f = e + t1 | 0; e = d; d = c; c = a; a = t1 + t2 | 0; } [a, c, d, e, f, g, h, k].forEach((v, j) => H[j] = H[j] + v | 0); }
    return H.map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
  }

  root.E = { byGroup, isBlank, hash32, rng, sig, mean, median, toDay, iso, addMonths, monthStart, today, toNum, toYes, profile, suggestMap, suggestUse, suggestRecipe, suggestJoin, bestId, bestName, joinStats, linker, mainKeys, nameMatches, tidyId, tidyName, rawId, spellings, label, JEV_VERSION, JEV_GBP_PER_TOKEN, JEV_TEMPLATES, jevAnswer, jevTokens, indexTables, featureList, factsFor, buildRows, ALGOS, train, score, raw, explain, evaluate, atThreshold, TIMES, chances, by, byDate, missBy, forecast, IMPACT, impact, effect, readiness, findLeaks, splitRows, drift, LIMITS, sha256, auc, tick };
})(typeof window === 'undefined' ? globalThis : window);
