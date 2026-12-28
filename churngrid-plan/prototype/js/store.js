/* State, tenancy, versions, permissions, the audit chain, and the simulated history of each workspace. */
'use strict';
const DAY = 864e5, VERSION = 13;
const ROLES = ['Owner', 'Admin', 'Analyst', 'Account manager', 'Viewer'];
/* The same matrix as BUILD_PLAN section 5.2 */
const PERMS = {
  read: ['Read records, scores, versions and history', 'Owner,Admin,Analyst,Account manager,Viewer'],
  act: ['Score one record and work on actions', 'Owner,Admin,Analyst,Account manager'],
  build: ['Sources, data map, recipe, training, scoring a file and making a report', 'Owner,Admin,Analyst'],
  promote: ['Put a version live, go back to an earlier one, score everyone', 'Owner,Admin,Analyst'],
  config: ['Questions, risk bands, retraining, how long things are kept, and who gets the digest and the report', 'Owner,Admin'],
  keys: ['API keys, webhooks and connections', 'Owner,Admin'],
  team: ['Team, roles, company sign-on and SCIM', 'Owner,Admin'],
  audit: ['Read and export the audit trail', 'Owner,Admin,Analyst'],
  privacy: ['Export and erase a person or a record', 'Owner,Admin'],
  workspace: ['Create workspaces', 'Owner,Admin'],
  destroy: ['Delete a workspace or a question', 'Owner'],
  installation: ['See how the installation is doing', 'Owner']
};
const PEOPLE = {
  alex: { id: 'alex', name: 'Alex Marlow', email: 'alex@northfold.example' },
  jon: { id: 'jon', name: 'Jon Feld', email: 'jon@northfold.example' },
  priya: { id: 'priya', name: 'Priya Nand', email: 'priya@northfold.example' }
};
const SOURCE_TYPES = {
  postgres: { name: 'PostgreSQL', kind: 'db', port: 5432, icon: 'database', sub: 'Read-only database sign-in' }, mysql: { name: 'MySQL or MariaDB', kind: 'db', port: 3306, icon: 'database', sub: 'Read-only database sign-in' }, sqlserver: { name: 'SQL Server', kind: 'db', port: 1433, icon: 'database', sub: '2016 or later, or Azure SQL' },
  s3: { name: 'Amazon S3 or compatible', kind: 's3', icon: 'cloud', sub: 'Files in a bucket, also at R2 or MinIO' }, file: { name: 'Upload a file', kind: 'file', icon: 'file-up', sub: 'XLSX, CSV, TSV, Parquet or JSON Lines' }, hubspot: { name: 'HubSpot', kind: 'hubspot', icon: 'users', sub: 'Companies, deals, contacts and tickets' },
  xero: { name: 'Xero', kind: 'books', icon: 'receipt', sub: 'Sales invoices and when they were paid' }, quickbooks: { name: 'QuickBooks Online', kind: 'books', icon: 'receipt', sub: 'Sales invoices and when they were paid' }, sage: { name: 'Sage Accounting', kind: 'books', icon: 'receipt', sub: 'Sales invoices and when they were paid' },
  sheets: { name: 'Google Sheets', kind: 'sheets', icon: 'file', sub: 'One sheet that you choose at Google' }, link: { name: 'CSV from a link', kind: 'link', icon: 'link', sub: 'An https address that gives the file' }
};
const PLAYS = ['Call the client', 'Book a service review', 'Offer an early renewal', 'Fix open service issues', 'Review the price'];

const S = { v: VERSION, user: null, theme: null, orgs: [], ws: [], current: null, users: {} };
let route = { page: 'signin', arg: null };
const U = { tab: {}, sort: {}, page: {}, q: {}, form: {}, err: {}, dialog: null, job: null, auth: {}, score: {}, conn: {} }; // screen state only
const W = () => S.ws.find(w => w.id === S.current), org = (w = W()) => w && S.orgs.find(o => o.id === w.org), me = () => S.user && PEOPLE[S.user] || (S.orgs.flatMap(o => o.members).find(m => m.id === S.user)) || { name: 'Someone' };
const roleIn = o => o ? (o.members.find(m => m.id === S.user && m.status !== 'Suspended') || {}).role : null, roleName = () => roleIn(org()) || 'Viewer';
const can = p => PERMS[p][1].split(',').includes(roleName());
/* The organisation that was made first runs the installation. The others on it are its customers (FR-177) */
const runsIt = () => org() === S.orgs[0];
const shown = page => page === 'audit' ? can('audit') : page !== 'installation' || runsIt();
/* Which permission each action needs. Anything not listed is open to every signed-in member. */
const NEEDS = {};
const need = (p, ...acts) => acts.forEach(a => NEEDS[a] = p);
const may = act => !NEEDS[act] || !S.user || !W() || can(NEEDS[act]);

const goal = (w = W()) => last(w.versions.goal).data, last = a => a[a.length - 1];
const bands = (w = W()) => last(w.versions.bands).data;
const bandOf = (p, w = W()) => { const b = bands(w); return p >= b.high ? 'high' : p >= b.medium ? 'medium' : 'low'; };
const BAND = { high: ['High', 'bad', 'triangle-alert'], medium: ['Medium', 'warn', 'circle-alert'], low: ['Low', '', 'circle-check'] };
const riskBadge = p => { const b = BAND[bandOf(p)]; return badge(`${b[0]} ${F.pct(p)}`, b[1], b[2]); };
const heat = p => { const b = bands(); return p >= b.high * 1.6 ? 'r4' : p >= b.high ? 'r3' : p >= b.medium ? 'r2' : p >= b.medium / 2 ? 'r1' : 'r0'; };
const ver = (w, kind, v) => w.versions[kind].find(x => x.v === v) || last(w.versions[kind]);
const cur = (kind, w = W()) => last(w.versions[kind]);
const model = (v, w = W()) => w.models.find(m => m.v === v), live = (w = W()) => w.models.find(m => m.stage === 'live');
const mainTable = (w = W()) => { const m = cur('map', w); return m && w.tables.find(t => t.key === m.data.main); };
const colLabel = (t, c) => (t.renamed && t.renamed[c]) || c;

/* ---------- audit: two chains (organisation and workspace); each entry carries the hash of the one before ---------- */
const auditText = e => JSON.stringify([e.prev, e.seq, e.at, e.type, e.by, e.via, e.ip, e.goal, e.text, e.ref, e.detail || null]);
const auditHash = e => E.sha256(auditText(e));
function append(chain, type, text, o) { const e = { seq: chain.length + 1, at: o.at || Date.now(), type, by: o.by || me().name, via: o.via || (o.by === 'Schedule' ? 'Schedule' : 'Console'), ip: o.by === 'Schedule' ? '' : o.ip || '192.0.2.44', goal: o.goal || '', text, ref: o.ref || '', prev: chain.length ? last(chain).hash : '0'.repeat(64) }; if (o.detail) e.detail = o.detail; e.hash = auditHash(e); chain.push(e); return e; }
function audit(type, text, o = {}, w = W()) { return append(w.audit, type, text, { goal: w.g && !o.wide ? w.g.name : '', ...o }); }
function auditOrg(type, text, o = {}, x = org()) { return append(x.audit, type, text, o); }
function saveVersion(kind, data, note, o = {}, w = W()) { const list = w.versions[kind], v = list.length ? last(list).v + 1 : 1, x = { v, at: o.at || Date.now(), by: o.by || me().name, note, data: structuredClone(data), hash: E.sha256(kind + JSON.stringify(data)) }; if (o.mapV) x.mapV = o.mapV; if (o.from) x.from = o.from; list.push(x); audit(`${kind}.saved`, `${KIND[kind]} v${v} saved: ${note}`, { at: o.at, by: o.by, ref: `${kind} v${v}`, detail: { hash: x.hash.slice(0, 16), ...(o.detail || {}) } }, w); return x; }
function rechain(c) { c.sort((a, b) => a.at - b.at); let prev = '0'.repeat(64); c.forEach((e, i) => { e.seq = i + 1; e.prev = prev; prev = e.hash = auditHash(e); }); } // only for the made-up history
const KIND = { goal: 'Question', map: 'Data map', recipe: 'Recipe', bands: 'Risk bands', policy: 'Retraining rules' };
function notify(kind, title, text, go, o = {}, w = W()) { w.notes.unshift({ id: uid('n'), goal: w.g && w.g.id, kind, title, text, go, at: o.at || Date.now(), read: !!o.read }); }
let _u = 0; const uid = p => p + '-' + Date.now().toString(36) + (++_u).toString(36) + Math.random().toString(36).slice(2, 5);

/* ---------- workspaces ---------- */
const CHURN = { noun: 'client', nouns: 'clients', will: 'leave', past: 'left', stay: 'stayed', horizon: 90, valueMonths: 12, question: 'Which clients are likely to leave in the next 90 days?' };
const GOAL_KEYS = ['versions', 'draft', 'datasets', 'models', 'runs', 'scores', 'history', 'singles', 'actions', 'setup', 'digest', 'reports', 'board'];
const newGoal = (name, o = {}) => ({ id: uid('goal'), slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40), name, versions: { goal: [], map: [], recipe: [], bands: [], policy: [] }, draft: {}, datasets: [], models: [], runs: [], scores: {}, history: {}, singles: [], actions: [], setup: o.setup ? { step: 0, max: 0 } : null, digest: { on: false, day: 'Monday', time: '08:00', n: 5, band: 'medium', skip: true, names: true, assign: {}, sent: [] }, reports: [], board: { auto: false, names: true, to: [] } });
/* The chance within 30, 60, 90 and 180 days, when the version learned them */
const whenOf = (w, m, x, p) => E.chances(m.tr, ver(w, 'goal', m.goalV).data.horizon, x, p);
/* A workspace holds several goals (questions). Reading w.models, w.scores and so on means "of the goal that is open". */
const WS = { get g() { return this.goals.find(g => g.id === this.gid); } };
GOAL_KEYS.forEach(k => Object.defineProperty(WS, k, { get() { return this.g[k]; }, set(v) { this.g[k] = v; } }));
function newWorkspace(id, orgId, name, about, o = {}) {
  const g = newGoal(o.goal || 'Clients who may leave', o);
  return Object.assign(Object.create(WS), { id, org: orgId, name, about, seed: o.seed || E.hash32(name) % 9999, n: o.n || 380, seeded: o.seeded || null, ready: !o.seeded, goals: [g], gid: g.id, sources: [], tables: [], keys: [], hooks: [], audit: [], notes: [], erased: [], blocked: [], approval: false, conn: { jev: { on: false, budget: 5, model: E.JEV_VERSION, spent: 0 }, companies: { on: false }, hubspot: { on: false, maps: [], write: true, log: [] }, email: true }, retention: { singles: 365, runs: 24, snapshots: 24, audit: 84 } });
}
function firstVersions(w, g, o) { saveVersion('goal', g, 'First version', o, w); saveVersion('bands', { high: 0.25, medium: 0.1 }, 'Starting bands', o, w); saveVersion('policy', { driftAt: 0.25, everyDays: 90, auto: true }, 'Starting rules', o, w); }
const orgSecurity = domain => ({ audit: [], security: { twoFactor: true, sessionHours: 12, trustDays: 30 }, sso: { on: false, enforce: false, protocol: 'saml', domains: [{ name: domain, ok: false, token: 'churngrid-verification=' + E.sha256(domain).slice(0, 24) }], jitRole: 'Viewer', jit: true, breakGlass: '', idp: '' }, scim: { tokens: [], groups: [], users: 0 } });
const newUser = id => S.users[id] = S.users[id] || { mfa: null, passkeys: [], sessions: [], usedStep: null };
function boot() {
  S.orgs = [
    { id: 'org_northfold', name: 'Northfold Group', ...orgSecurity('northfold.example'), members: [{ ...PEOPLE.alex, role: 'Owner', status: 'Active', seen: Date.now() }, { ...PEOPLE.jon, role: 'Analyst', status: 'Active', seen: Date.now() - 2 * 36e5 }, { ...PEOPLE.priya, role: 'Account manager', status: 'Active', seen: Date.now() - 26 * 36e5 }, { id: 'marta', name: 'Marta Ilves', email: 'marta@northfold.example', role: 'Account manager', status: 'Active', seen: Date.now() - 5 * DAY }, { id: 'sam', name: 'Sam Orrell', email: 'sam@northfold.example', role: 'Viewer', status: 'Invited', seen: null }] },
    { id: 'org_calder', name: 'Calder & Finch', ...orgSecurity('calderfinch.example'), members: [{ id: 'noor', name: 'Noor Calder', email: 'noor@calderfinch.example', role: 'Owner', status: 'Active', seen: Date.now() - 3 * 36e5 }, { ...PEOPLE.alex, role: 'Viewer', status: 'Active', seen: Date.now() - 9 * DAY }] }];
  Object.assign(S.orgs[0].sso, { on: true, idp: 'Northfold ID (made up)', cert: E.sha256('northfold'), tested: Date.now() - 80 * DAY, breakGlass: 'alex' }); S.orgs[0].sso.domains[0].ok = true;
  S.ws = [
    newWorkspace('ws_harbour', 'org_northfold', 'Harbour IT Support', 'Managed IT support contracts', { seed: 41, n: 420, seeded: 'harbour' }),
    newWorkspace('ws_tidewell', 'org_northfold', 'Tidewell Payroll', 'Late payment by payroll accounts', { seed: 12, seeded: 'tidewell' }),
    newWorkspace('ws_brightmoor', 'org_northfold', 'Brightmoor Cleaning', 'Small cleaning contracts, newly connected', { seed: 5, n: 46, seeded: 'brightmoor' }),
    newWorkspace('ws_calder', 'org_calder', 'Calder Legal Retainers', 'Retainer clients of a legal practice', { seed: 17, n: 300, seeded: 'calder' })];
  S.ws[1].goals[0].name = 'Accounts that may pay late'; S.ws[1].goals[0].slug = 'accounts-that-may-pay-late';
  S.users = {}; for (const id of Object.keys(PEOPLE)) { const u = newUser(id); u.mfa = { secret: SEC.secret(), at: Date.now() - 200 * DAY, recovery: SEC.codes().map(c => ({ hash: SEC.hash(c), used: false })) }; } S.users.alex.passkeys.push({ id: uid('pk'), name: 'Work laptop', at: Date.now() - 90 * DAY, used: Date.now() - 2 * DAY });
  const N = S.orgs[0], t = d => Date.now() - d * DAY; auditOrg('org.created', 'Northfold Group created', { at: t(300), by: 'Alex Marlow' }, N); auditOrg('member.invited', 'Jon Feld invited as Analyst', { at: t(299), by: 'Alex Marlow', ref: 'Jon Feld' }, N); auditOrg('member.invited', 'Priya Nand invited as Account manager', { at: t(220), by: 'Alex Marlow', ref: 'Priya Nand' }, N); auditOrg('signin.failed', 'Wrong authenticator code', { at: t(6), by: 'Jon Feld', ip: '198.51.100.7' }, N); auditOrg('signin.ok', 'Signed in with a password and authenticator code', { at: t(6) + 40000, by: 'Jon Feld', ip: '198.51.100.7' }, N); auditOrg('member.invited', 'Sam Orrell invited as Viewer', { at: t(2), by: 'Alex Marlow', ref: 'Sam Orrell' }, N); auditOrg('org.created', 'Calder & Finch created', { at: t(140), by: 'Noor Calder' }, S.orgs[1]); auditOrg('member.invited', 'Alex Marlow invited as Viewer', { at: t(100), by: 'Noor Calder' }, S.orgs[1]);
}
/* a row whose ID was erased, or is nearly that and nobody has let in, stays out of every later copy */
const outOf = (w, t) => { const near = w.blocked.filter(b => t.cols.includes(b.col)).map(b => ({ ...b, i: t.cols.indexOf(b.col) })); return r => near.some(b => E.sha256(String(r[b.i]).trim()) === b.hash) ? 'erased' : near.some(b => E.sha256(E.tidyId(r[b.i]) ?? '') === b.near && !(w.letIn || []).includes(E.sha256(String(r[b.i]).trim()))) ? 'alike' : ''; };
function addTable(w, src, t) { const out = outOf(w, t); let key = t.name.toLowerCase().replace(/\W+/g, '_'), k = key, i = 2; while (w.tables.some(x => x.key === k)) k = key + '_' + i++; const o = { key: k, name: E.label(k), src: src.id, label: t.label || t.name, cols: [...t.cols], rows: t.rows.filter(r => !out(r)), alike: t.rows.filter(r => out(r) === 'alike').length }; o.profile = E.profile(o); w.tables.push(o); return o; }
const tableHash = t => E.sha256(t.key + t.cols.join() + t.rows.length + JSON.stringify(t.rows[0] || '') + JSON.stringify(t.rows[t.rows.length - 1] || ''));
function addSource(w, o, tables, at, by) {
  const s = { id: uid('src'), type: o.type, name: o.name, detail: o.detail || '', schedule: o.schedule || 'Daily at 02:00', status: 'ok', at, by, lastSync: at, snapshots: [], schemas: [], log: [], simulated: o.simulated !== false }; w.sources.push(s); const ts = tables.map(t => addTable(w, s, t));
  s.tables = ts.map(t => t.key); s.schemas.push({ v: 1, at, by, change: 'First version', cols: ts.reduce((n, t) => n + t.cols.length, 0) }); snapshot(w, s, at); audit('source.connected', `${o.name} connected (${SOURCE_TYPES[o.type].name}), ${plural(ts.length, 'table')}`, { at, by, ref: o.name }, w); return s;
}
function snapshot(w, s, at, note) { const ts = w.tables.filter(t => t.src === s.id), rows = ts.reduce((n, t) => n + t.rows.length, 0); s.snapshots.push({ v: s.snapshots.length ? last(s.snapshots).v + 1 : 1, at, rows, schemaV: last(s.schemas).v, note: note || '', hash: E.sha256(ts.map(tableHash).join() + at) }); s.lastSync = at; }

/* ---------- training and scoring against one workspace ---------- */
const pipeline = (w, m) => ({ map: m ? ver(w, 'map', m.mapV).data : cur('map', w).data, recipe: m ? ver(w, 'recipe', m.recipeV).data : cur('recipe', w).data });
function buildSet(w, now) { const { map, recipe } = pipeline(w); return E.buildRows(w.tables, map, recipe, { train: true, now, horizon: goal(w).horizon }); }
function recordModel(w, tr, set, o) {
  const at = o.at || Date.now(), by = o.by || me().name, mapV = cur('map', w).v, recipeV = cur('recipe', w).v, d = { v: w.datasets.length + 1, at, by, rows: tr.rows, records: tr.records, outcomes: tr.outcomes, mapV, recipeV, goalV: cur('goal', w).v, facts: tr.feats.length, snapshots: w.sources.map(s => ({ src: s.name, v: last(s.snapshots).v })), hash: E.sha256('ds' + tr.rows + mapV + recipeV + at) }; w.datasets.push(d);
  const m = { v: w.models.length ? Math.max(...w.models.map(x => x.v)) + 1 : 1, at, by, note: o.note || '', stage: 'candidate', algo: tr.algo, tr, datasetV: d.v, mapV, recipeV, goalV: d.goalV, seed: o.seed || 7, low: tr.outcomes < E.LIMITS.goodOutcomes, promoted: [], hash: E.sha256('m' + JSON.stringify(tr.model).slice(0, 4000) + at) };
  delete tr.eval._pm; w.models.push(m); audit('model.trained', `Version ${m.v} trained: ${E.ALGOS[tr.algo]}, ${plural(tr.outcomes, 'known outcome')}`, { at, by, ref: `Version ${m.v}` }, w); return m;
}
const TOP = (parts) => parts.slice(0, 5);
function scoreAll(w, m, asOf, o = {}) {
  const { map, recipe } = pipeline(w, m), b = E.buildRows(w.tables, map, recipe, { asOf }), at = o.at || Date.now(), latest = o.latest !== false, main = w.tables.find(t => t.key === map.main), mi = map.money ? main.cols.indexOf(map.money) : -1, ti = map.term ? main.cols.indexOf(map.term) : -1, next = {}; let high = 0;
  for (const r of b.rows) { const p = E.score(m.tr.model, r.x), row = b.idx.byId.get(r.id), money = mi < 0 ? NaN : E.toNum(row[mi]), term = ti < 0 ? NaN : E.toNum(row[ti]), worth = Number.isNaN(money) ? null : money * (term > 0 ? term : goal(w).valueMonths); if (bandOf(p, w) === 'high') high++; (w.history[r.id] = w.history[r.id] || []).push({ asOf, p, v: m.v }); if (latest) next[r.id] = { p, v: m.v, at, asOf, t: whenOf(w, m, r.x, p), worth, risk: worth === null ? null : worth * p }; }
  if (latest) { const old = w.scores; w.scores = next; for (const id in next) { const ex = E.explain(m.tr.model, b.rows.find(r => r.id === id).x); next[id].base = ex.base; next[id].parts = ex.parts; if (old[id]) next[id].was = { p: old[id].p, parts: old[id].parts, asOf: old[id].asOf, v: old[id].v }; } Object.entries(next).sort((a, c) => (c[1].risk ?? c[1].p) - (a[1].risk ?? a[1].p)).forEach(([, s], i) => s.rank = i + 1); }
  const run = { id: 'RUN-' + String(w.runs.length + 1).padStart(4, '0'), at, asOf, v: m.v, n: b.rows.length, high, value: latest ? Object.values(next).reduce((s, x) => s + (x.risk || 0), 0) : null, kind: o.kind || 'Scheduled', by: o.by || 'Schedule', status: 'Finished' }; w.runs.push(run); audit('scores.run', `${plural(run.n, 'record')} scored with version ${m.v}, ${high} high risk`, { at, by: run.by, ref: run.id }, w); return run;
}
function goLive(w, m, note, o = {}) { const prev = live(w); if (prev && prev !== m) prev.stage = 'retired'; m.stage = 'live'; m.promoted.push({ at: o.at || Date.now(), by: o.by || me().name, note }); audit('model.live', `Version ${m.v} is live${prev && prev !== m ? `, replacing version ${prev.v}` : ''}: ${note}`, { ...o, ref: `Version ${m.v}` }, w); }
/* a client as the screens show it */
const LISTS = new WeakMap();
function clientList(w = W()) {
  const hit = LISTS.get(w.g); if (hit && hit.stamp === listStamp(w)) return hit.rows; const map = cur('map', w); if (!map) return []; const t = mainTable(w), M = map.data, ix = E.indexTables([t], { ...M, joins: [] }, cur('recipe', w)?.data || { steps: [] }), g = c => c ? t.cols.indexOf(c) : -1, [ni, oi, mi, si, li, ti] = [g(M.name), g(M.owner), g(M.money), t.cols.findIndex(c => /sector|industry|segment|type$/i.test(c)), M.outcome.col ? g(M.outcome.col) : -1, g(M.term)], sti = g(M.start);
  const rows = ix.ids.map(id => { const r = ix.byId.get(id), s = w.scores[id], o = li < 0 ? null : r[li], gone = M.outcome.kind === 'date' ? E.toDay(o) : null, known = M.outcome.kind === 'yesno' && E.toYes(o) === 1; return { id, name: ni < 0 ? id : r[ni] || id, owner: oi < 0 ? '' : r[oi] || '', money: mi < 0 ? null : E.toNum(r[mi]), sector: si < 0 ? '' : r[si] || '', term: ti < 0 ? null : E.toNum(r[ti]), start: sti < 0 ? null : E.toDay(r[sti]), gone, known, s, row: r }; });
  LISTS.set(w.g, { stamp: listStamp(w), rows }); return rows;
}
const listStamp = w => [w.runs.length, w.versions.map.length, w.versions.recipe.length, w.sources.map(s => last(s.snapshots).v).join(), w.erased.length].join('|');
const client = id => clientList().find(c => c.id === id);
/* Rows of a joined table that belong to one record, by the same rule the recipe uses */
const joinLink = (j, w = W()) => E.linker(mainTable(w), cur('map', w).data, j, !(cur('recipe', w)?.data.steps || []).some(s => s.kind === 'tidyids' && !s.on));
const relRows = (j, id, w = W()) => { const t = w.tables.find(x => x.key === j.table); if (!t) return []; const i = t.cols.indexOf(j.key), L = joinLink(j, w); return t.rows.filter(r => L.to(r[i]) === id); };
const active = () => clientList().filter(c => c.s);
const featsOf = (m = live(), w = W()) => m ? m.tr.feats : [];
const topReasons = (s, n = 2) => { const f = featsOf(); return s && s.parts ? s.parts.filter(p => p.pts > 0.002).slice(0, n).map(p => { const x = f.find(f => f.key === p.key); return x ? `${x.label}: ${F.fact(x, p.value)}` : ''; }).filter(Boolean).join('; ') : ''; };
const mainReason = s => { const f = featsOf(), p = s && s.parts && s.parts.find(p => p.pts > 0); if (!p) return ''; const x = f.find(f => f.key === p.key); return x ? `${x.label}: ${F.fact(x, p.value)}` : ''; };

/* ---------- each demo workspace is really trained when first opened ---------- */
const SEEDS = {
  async harbour(w, say) {
    const now = E.today(), T = d => Date.now() - d * DAY, u = MOCK.universe(w.seed, w.n), C = MOCK.COLS;
    firstVersions(w, CHURN, { at: T(262), by: 'Alex Marlow' });
    addSource(w, { type: 'postgres', name: 'Operations database', detail: 'db.harbour.example:5432 / operations', schedule: 'Daily at 02:00' }, [{ name: 'clients', cols: C.clients, rows: u.clients }], T(262), 'Jon Feld');
    addSource(w, { type: 's3', name: 'Invoice archive', detail: 's3://harbour-finance/invoices/', schedule: 'Daily at 02:15' }, [{ name: 'invoices', cols: C.invoices, rows: u.invoices }], T(261), 'Jon Feld');
    saveVersion('map', E.suggestMap(w.tables), 'Clients and invoices', { at: T(261), by: 'Jon Feld' }, w); saveVersion('recipe', { steps: E.suggestRecipe(w.tables, cur('map', w).data) }, 'Suggested steps', { at: T(261), by: 'Jon Feld', mapV: 1 }, w);
    const fitOne = async (days, algos, note, by) => { const set = buildSet(w, now - days), tr = await E.train(set, { algos, horizon: 90, seed: 7, refit: false, timing: algos[0] !== 'logit', onProgress: (f, s) => say(s) }); return recordModel(w, tr, set, { at: T(days), by, note }); };
    say('Rebuilding version 1'); const m1 = await fitOne(210, ['logit'], 'First model, from clients and invoices', 'Jon Feld'); goLive(w, m1, 'First live version', { at: T(209), by: 'Alex Marlow' }); for (const d of [184, 153, 123]) scoreAll(w, m1, now - d, { at: T(d), latest: false });
    const s3 = addSource(w, { type: 'file', name: 'Support desk export', detail: 'support-tickets.xlsx, weekly upload', schedule: 'When a new file arrives' }, [{ name: 'tickets', cols: C.tickets, rows: u.tickets }], T(118), 'Jon Feld');
    saveVersion('map', E.suggestMap(w.tables), 'Added support tickets', { at: T(118), by: 'Jon Feld' }, w); saveVersion('recipe', { steps: E.suggestRecipe(w.tables, cur('map', w).data) }, 'Added ticket facts', { at: T(118), by: 'Jon Feld', mapV: 2 }, w);
    say('Rebuilding version 2'); const m2 = await fitOne(112, ['forest'], 'Added support tickets', 'Jon Feld'); goLive(w, m2, 'Finds more leavers than version 1 in the same months', { at: T(110), by: 'Alex Marlow' });
    for (const d of [92, 61, 31]) scoreAll(w, m2, now - d, { at: T(d), latest: d === 31 });
    const past = pastActions(w, now, [184, 153, 123, 92, 61, 31]);
    w.conn.jev.on = true; audit('connection.on', 'Jev switched on, monthly limit £5', { at: T(9), by: 'Alex Marlow', ref: 'Jev' }, w);
    const steps = structuredClone(cur('recipe', w).data.steps); steps.push(jevStep(E.JEV_TEMPLATES[0], 'tickets', 'note')); saveVersion('recipe', { steps }, 'Added Jev: sounds unhappy', { at: T(8), by: 'Jon Feld', mapV: 2 }, w); w.conn.jev.spent = 0.02;
    say('Rebuilding version 3'); await fitOne(3, ['boost'], 'Reads ticket notes with Jev', 'Jon Feld');
    say('Scoring clients'); scoreAll(w, m2, now, { at: Date.now() - 5 * 36e5 });
    for (const s of w.sources) { for (const d of [90, 60, 30, s === s3 ? 7 : 0.25]) snapshot(w, s, T(d)); s.log.push({ at: T(1), text: 'Synced', ok: true }); }
    s3.status = 'drift'; s3.drift = { table: 'tickets', from: 'satisfaction', to: 'csat_score', at: T(0.3) }; s3.log.push({ at: T(0.3), text: 'Stopped: the column “satisfaction” is missing and “csat_score” is new', ok: false }); audit('source.drift', 'Support desk export changed shape. The last good snapshot stays in use', { at: T(0.3), by: 'Schedule', ref: 'Support desk export' }, w);
    const top = Object.entries(w.scores).sort((a, b) => a[1].rank - b[1].rank).map(x => x[0]), act = (i, o) => w.actions.push({ id: 'ACT-' + (101 + w.actions.length), client: top[i], play: PLAYS[i % PLAYS.length], owner: 'Priya Nand', due: now + 4, status: 'todo', note: '', at: T(2), by: 'Priya Nand', p: w.scores[top[i]].p, v: 2, outcome: null, ...o });
    act(0, { play: 'Book a service review', due: now + 2, note: 'Three slow fixes in a row. Bring the service lead.' }); act(2, { owner: 'Marta Ilves', status: 'doing', due: now + 1 }); act(5, { owner: 'Tom Ashdown', due: now - 3, at: T(12) }); act(40, { status: 'done', outcome: 'stayed', due: now - 20, at: T(34), note: 'Renewed for 12 months.' }); act(52, { status: 'done', outcome: 'stayed', owner: 'Marta Ilves', due: now - 18, at: T(30) });
    for (const a of past) w.actions.push({ id: 'ACT-' + (101 + w.actions.length), ...a });
    const monday = now - (new Date(now * DAY).getUTCDay() + 6) % 7; Object.assign(w.digest, { on: true, sent: [21, 14, 7, 0].map(d => ({ at: (monday - d) * DAY + 8 * 36e5, n: 2, kind: 'Weekly' })).filter(x => x.at < Date.now()).reverse() }); audit('digest.on', 'Weekly digest switched on, Mondays at 08:00', { at: T(26), by: 'Alex Marlow' }, w);
    w.keys.push({ id: uid('key'), name: 'CRM nightly job', prefix: 'cg_demo_7Kq2', scopes: ['scores:write', 'scores:read'], at: T(100), by: 'Alex Marlow', used: T(0.4), status: 'Active', days: 365, expires: now + 265, from: '' }); w.hooks.push({ id: uid('wh'), url: 'https://crm.harbour.example/hooks/churngrid', events: ['score.high', 'run.finished'], status: 'Active', calls: [{ at: Date.now() - 5 * 36e5, type: 'run.finished', said: 'Answered 200' }, { at: Date.now() - 5 * 36e5, type: 'score.high', said: 'Answered 200', tries: 2 }, { at: T(1), type: 'score.high', said: 'Answered 200' }] });
    notify('source', 'The last sync of HubSpot failed', 'Nothing newer arrives until it works again. Its page says why.', 'sources', { at: T(9), read: true }, w); notify('model', 'Version 3 is ready to check', 'See how good it is before it goes live.', 'version:3', { at: T(3) }, w); notify('source', 'The columns of Support desk export have changed', 'It is not copied until you say what happened to them.', 'source:' + s3.id, { at: T(0.3) }, w);
    w.hooks.length && await SEEDS.deals(w, say);
  },
  async deals(w, say) { // a second question in the same workspace, from HubSpot deals
    const now = E.today(), T = d => Date.now() - d * DAY, first = w.gid, t = MOCK.deals(77), g = newGoal('Deals that may be lost'); w.goals.push(g); w.gid = g.id;
    const s = addSource(w, { type: 'hubspot', name: 'HubSpot', detail: 'Harbour demo account (account 20260041)', schedule: 'Every hour' }, [{ name: 'deals', cols: t.cols, rows: t.rows }], T(50), 'Alex Marlow'); s.log.push({ at: T(0.04), text: 'Synced', ok: true }); s.lastSync = T(0.04);
    w.conn.hubspot = { on: true, account: 'Harbour demo account', portal: '20260041', at: T(50), by: 'Alex Marlow', write: true, log: [], maps: [{ type: 'companies', goal: first, match: 'client_id' }, { type: 'deals', goal: g.id, match: 'hs_object_id' }] }; audit('hubspot.connected', 'HubSpot connected', { at: T(50), by: 'Alex Marlow', wide: true }, w);
    firstVersions(w, { noun: 'deal', nouns: 'deals', will: 'be lost', past: 'were lost', stay: 'were won', horizon: 60, valueMonths: 1, question: 'Which open deals are likely to be lost?' }, { at: T(48), by: 'Jon Feld' }); w.versions.bands[0].data = { high: 0.6, medium: 0.4 };
    saveVersion('map', E.suggestMap(w.tables.filter(x => x.key === 'deals')), 'HubSpot deals, one row per deal', { at: T(48), by: 'Jon Feld' }, w); saveVersion('recipe', { steps: E.suggestRecipe(w.tables, cur('map', w).data) }, 'Suggested steps', { at: T(48), by: 'Jon Feld', mapV: 1 }, w);
    say('Rebuilding the deals model'); const set = buildSet(w, now), tr = await E.train(set, { algos: ['boost'], horizon: 60, seed: 9, refit: false }), m = recordModel(w, tr, set, { at: T(40), by: 'Jon Feld', note: 'First deals model' }); goLive(w, m, 'First live version', { at: T(39), by: 'Alex Marlow' }); scoreAll(w, m, now - 7, { at: T(7) }); scoreAll(w, m, now, { at: T(0.05) }); w.gid = first;
  },
  async tidewell(w, say) {
    const now = E.today(), T = d => Date.now() - d * DAY, t = MOCK.reviews(w.seed);
    firstVersions(w, { noun: 'account', nouns: 'accounts', will: 'pay late', past: 'paid late', stay: 'paid on time', horizon: 30, valueMonths: 1, question: 'Which accounts are likely to pay this quarter’s invoice late?' }, { at: T(75), by: 'Alex Marlow' }); w.versions.bands[0].data = { high: 0.4, medium: 0.2 };
    addSource(w, { type: 'sqlserver', name: 'Payroll ledger', detail: 'sql.tidewell.example:1433 / ledger', schedule: 'Weekly on Monday' }, [{ name: 'quarterly_reviews', cols: t.cols, rows: t.rows }], T(75), 'Jon Feld');
    saveVersion('map', E.suggestMap(w.tables), 'One row per account and quarter', { at: T(75), by: 'Jon Feld' }, w); saveVersion('recipe', { steps: E.suggestRecipe(w.tables, cur('map', w).data) }, 'Suggested steps', { at: T(75), by: 'Jon Feld', mapV: 1 }, w);
    say('Rebuilding version 1'); let set = buildSet(w, now - 60), tr = await E.train(set, { algos: ['logit'], horizon: 30, seed: 3, refit: false }); const m1 = recordModel(w, tr, set, { at: T(60), by: 'Jon Feld', note: 'Simple first version' }); goLive(w, m1, 'First live version', { at: T(59), by: 'Alex Marlow' });
    say('Rebuilding version 2'); set = buildSet(w, now); tr = await E.train(set, { algos: ['forest', 'boost'], horizon: 30, seed: 3, refit: false }); const m2 = recordModel(w, tr, set, { at: T(6), by: 'Jon Feld', note: 'Compared two tree models' }); goLive(w, m2, 'Better at finding late payers', { at: T(5), by: 'Alex Marlow' });
    scoreAll(w, m2, now, { at: T(1) });
  },
  async brightmoor(w) {
    const T = d => Date.now() - d * DAY, u = MOCK.universe(w.seed, w.n), C = MOCK.COLS; firstVersions(w, CHURN, { at: T(4), by: 'Jon Feld' });
    addSource(w, { type: 'hubspot', name: 'HubSpot companies', detail: 'Brightmoor demo account (account 20260077)', schedule: 'Every hour' }, [{ name: 'companies', cols: C.companies, rows: u.clients }], T(4), 'Jon Feld'); w.conn.hubspot = { on: true, account: 'Brightmoor demo account', portal: '20260077', at: T(4), by: 'Alex Marlow', write: true, log: [], maps: [{ type: 'companies', goal: w.gid, match: 'hs_object_id' }] };
    saveVersion('map', E.suggestMap(w.tables), 'HubSpot companies', { at: T(4), by: 'Jon Feld' }, w); saveVersion('recipe', { steps: E.suggestRecipe(w.tables, cur('map', w).data) }, 'Suggested steps', { at: T(4), by: 'Jon Feld', mapV: 1 }, w);
  },
  async calder(w, say) {
    const now = E.today(), T = d => Date.now() - d * DAY, u = MOCK.universe(w.seed, w.n), C = MOCK.COLS, by = 'Noor Calder'; firstVersions(w, CHURN, { at: T(130), by });
    addSource(w, { type: 'mysql', name: 'Practice system', detail: 'mysql.calderfinch.example:3306 / practice', schedule: 'Daily at 03:00' }, [{ name: 'clients', cols: C.clients, rows: u.clients }, { name: 'invoices', cols: C.invoices, rows: u.invoices }, { name: 'tickets', cols: C.tickets, rows: u.tickets }], T(130), by);
    saveVersion('map', E.suggestMap(w.tables), 'First map', { at: T(130), by }, w); saveVersion('recipe', { steps: E.suggestRecipe(w.tables, cur('map', w).data) }, 'Suggested steps', { at: T(130), by, mapV: 1 }, w);
    say('Rebuilding version 1'); const set = buildSet(w, now - 40), tr = await E.train(set, { algos: ['boost'], horizon: 90, seed: 5, refit: false, timing: true }), m = recordModel(w, tr, set, { at: T(40), by, note: 'First model' }); goLive(w, m, 'First live version', { at: T(39), by }); for (const d of [31, 0]) scoreAll(w, m, now - d, { at: T(d) - 36e5 * 4, latest: true });
  }
};
/* Made-up history of who was contacted. It has an effect built in, so “Did it work?” has something real to find: some of the clients
   who would have left are not on the contacted list, as if the contact had kept them. Calls were given almost none. */
function pastActions(w, now, days) {
  const L = new Map(clientList(w).map(c => [c.id, c])), done = {}, out = [], kept = { 'Book a service review': 0.9, 'Offer an early renewal': 0.8, 'Call the client': 0.1 }, K = Object.keys(kept);
  for (const d of days) { const run = now - d; for (const id in w.history) { const h = w.history[id].find(h => h.asOf === run), c = L.get(id); if (!h || h.p < 0.03 || !c || (done[id] !== undefined && run - done[id] < 104)) continue; const k = E.hash32(id + '/' + run), play = K[[0, 0, 0, 1, 1, 1, 2, 2][k % 8]], at = run + (d === 92 ? 1 : 1 + (k >>> 4) % 5); if ((k >>> 8) % 100 >= 45 || at > now - 25 || (c.gone !== null && c.gone <= at)) continue; if (c.gone !== null && c.gone <= at + 104 && (k >>> 16) % 100 < kept[play] * 100) continue; done[id] = at; out.push({ client: id, play, owner: c.owner || 'Priya Nand', due: at + 7, status: 'done', note: '', at: at * DAY + 10 * 36e5, doneAt: at * DAY + 15 * 36e5, by: c.owner || 'Priya Nand', p: h.p, v: h.v, outcome: c.gone !== null && c.gone <= at + 90 ? 'left' : at + 90 > now ? 'early' : 'stayed' }); } }
  return out;
}
const jevStep = (q, table, col) => ({ id: 'jev_' + q.key + '_' + table, group: 'jev', kind: 'jev', table, title: `Jev: ${q.name.toLowerCase()}`, why: `Asked of every ${col}, then summed up over the 90 days before each reference date.`, params: { q: structuredClone(q), col }, on: true });

/* ---------- saved in this browser only (IndexedDB), so a refresh keeps your place ---------- */
const DB = {
  p: null, open() { return this.p = this.p || new Promise(r => { try { const q = indexedDB.open('churngrid-prototype', 1); q.onupgradeneeded = () => q.result.createObjectStore('s'); q.onsuccess = () => r(q.result); q.onerror = () => r(null); } catch { r(null); } }); },
  async get(k) { const d = await this.open(); return d ? new Promise(r => { try { const q = d.transaction('s').objectStore('s').get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(null); } catch { r(null); } }) : null; },
  async set(o) { const d = await this.open(); if (!d) return; try { const s = d.transaction('s', 'readwrite').objectStore('s'); for (const k in o) s.put(o[k], k); } catch { } },
  async clear() { const d = await this.open(); if (d) await new Promise(r => { const t = d.transaction('s', 'readwrite'); t.objectStore('s').clear(); t.oncomplete = t.onerror = r; }); }
};
const dirtyT = new Set(); let saveTimer = null;
const shell = w => ({ ...w, tables: undefined });
function persist(tables) { const w = W(); if (tables && w) dirtyT.add(w.id); clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 700); }
async function saveNow() { clearTimeout(saveTimer); const w = W(), o = { meta: { v: VERSION, day: E.today(), user: S.user, theme: S.theme, users: S.users, orgs: S.orgs, current: S.current, list: S.ws.map(x => x.id) } }; for (const x of S.ws) if (x === w || !x.saved) { x.saved = true; o['w:' + x.id] = shell(x); } for (const id of dirtyT) { const x = S.ws.find(x => x.id === id); if (x) o['t:' + id] = x.tables; } dirtyT.clear(); await DB.set(o); }
async function restore() { const m = await DB.get('meta'); if (!m || m.v !== VERSION) return false; const ws = []; for (const id of m.list) { const w = await DB.get('w:' + id); if (!w) return false; w.tables = (await DB.get('t:' + id)) || []; ws.push(Object.setPrototypeOf(w, WS)); } Object.assign(S, { user: m.user, theme: m.theme, users: m.users, orgs: m.orgs, ws, current: m.current }); return true; }
