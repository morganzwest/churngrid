/* Core controls: dropdown, suggest box, date field, search box and slider.
   One popup, one set of keys. A dropdown with more than SEARCH_FROM options gets a search box. */
'use strict';
const SEARCH_FROM = 5, SHOW_MOST = 100, SUGGEST = {};
const plain = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const pairOf = x => Array.isArray(x) ? x : [x, x];

/* A real <select> stays in the form and holds the value; the button and list are what people see. */
const sel = (id, value, opts, o = {}) => {
  const L = opts.map(pairOf), now = L.find(x => String(x[0]) === String(value ?? '')) || L[0] || ['', ''], off = !!o.disabled || (o.ch && !may(o.ch));
  return `<span class="dd"><select${attr({ id: id + '-v', name: o.name || id, 'data-ch': o.ch, 'data-arg': o.arg, disabled: !!off, tabindex: -1, 'aria-hidden': 'true' })}>${L.map(([v, t, n]) => `<option value="${esc(v)}"${attr({ 'data-n': n })}${String(v) === String(value ?? '') ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select><button type="button" role="combobox" class="ddb"${attr({ id, 'data-dd': 1, 'aria-disabled': off ? 'true' : null, 'aria-label': o.label, 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-controls': id + '-p', 'aria-invalid': o.err ? 'true' : null, 'aria-describedby': o.err ? id + '-e' : null, title: o.ch && !may(o.ch) ? `Your role (${roleName()}) cannot do this` : null })}><span class="ddt${String(now[0]) === '' && /^(Choose|Pick|Select)/.test(now[1]) ? ' ph' : ''}">${esc(now[1])}</span>${ic('chevron-down')}</button></span>`;
};
/* Free text with suggestions. list() returns [value, name, note] and is only called when the box opens. */
const combo = (id, value, list, o = {}) => { SUGGEST[id] = list; return `<span class="dd cb"><input${attr({ id, name: o.name || id, value: value ?? '', type: 'text', role: 'combobox', placeholder: o.ph, autocomplete: 'off', 'data-cb': 1, 'aria-label': o.label, 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': id + '-p', 'aria-invalid': o.err ? 'true' : null, 'aria-describedby': o.err ? id + '-e' : null, maxlength: 200 })}><button type="button" class="ddx" data-cbx="1" tabindex="-1" aria-label="Show suggestions">${ic('chevron-down')}</button></span>`; };
/* A date is typed or picked. It is always written day first, as people here write it. */
const ddmm = d => d === null || d === undefined ? '' : new Date(d * 864e5).toLocaleDateString('en-GB', { timeZone: 'UTC' });
const dateBox = (id, value, o = {}) => { const d = E.toDay(value); return `<span class="dd cb"><input${attr({ id, name: o.name || id, value: d === null ? value ?? '' : ddmm(d), type: 'text', inputmode: 'numeric', placeholder: 'DD/MM/YYYY', autocomplete: 'off', 'data-dt': 1, 'aria-label': o.label, 'aria-invalid': o.err ? 'true' : null, 'aria-describedby': o.err ? id + '-e' : null, maxlength: 20 })}><button type="button" class="ddx" data-dtx="1" aria-haspopup="dialog" aria-expanded="false" aria-label="Open the calendar">${ic('calendar')}</button></span>`; };
/* Search box with its own icon and a clear button once something is typed. */
const searchBox = (id, value, o = {}) => `<span class="srch">${ic('search')}${inp(id, value, { ...o, type: 'search', ph: o.ph || 'Search' })}<button type="button" class="ddx" data-clear="${esc(id)}" aria-label="Clear the search">${ic('x')}</button></span>`;

/* ---------- the popup ---------- */
let dd = null; // { wrap, kind, from, pop, items, shown, i, q }
const itemsOf = d => d.kind === 'sel' ? [...$('select', d.wrap).options].map(o => ({ v: o.value, t: o.textContent, n: o.dataset.n, on: o.value === $('select', d.wrap).value })) : d.kind === 'cb' ? SUGGEST[d.from.id]().map(pairOf).map(([v, t, n]) => ({ v: String(v), t: String(t), n })) : [];
const matching = (L, q) => { const W_ = plain(q).split(/\s+/).filter(Boolean); return W_.length ? L.filter(x => { const s = plain(x.t + ' ' + (x.n || '') + ' ' + x.v); return W_.every(w => s.includes(w)); }) : L; };
function marked(t, q) { const w = plain(q).split(/\s+/).filter(Boolean)[0]; if (!w || plain(t).length !== t.length) return esc(t); const i = plain(t).indexOf(w); return i < 0 ? esc(t) : esc(t.slice(0, i)) + `<mark>${esc(t.slice(i, i + w.length))}</mark>` + esc(t.slice(i + w.length)); }

function openDD(wrap, kind, how = {}) {
  closeDD(); closeMenu(); tip.hide();
  const from = kind === 'sel' ? $('.ddb', wrap) : $('input', wrap); if (from.disabled || barred(from)) return;
  const pop = document.createElement('div'); pop.className = 'ddp' + (kind === 'dt' ? ' cal' : ''); pop.dataset.id = from.id;
  dd = { wrap, kind, from, pop, q: '', i: -1 };
  if (kind === 'dt') { const d = E.toDay(from.value); dd.day = d === null ? E.today() : d; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Choose a date'); pop.id = from.id + '-p'; wrap.append(pop); drawCal(); }
  else {
    dd.items = itemsOf(dd); dd.find = kind === 'sel' && dd.items.length > SEARCH_FROM; if (kind === 'cb') dd.q = how.all ? '' : from.value;
    const name = from.getAttribute('aria-label') || $(`label[for="${CSS.escape(from.id)}"]`)?.textContent.trim() || 'Options';
    pop.innerHTML = (dd.find ? `<div class="ddq">${ic('search')}<input type="text" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="${esc(from.id)}-p" aria-label="Search ${esc(name)}" placeholder="Search" autocomplete="off" spellcheck="false"></div>` : '') + `<div class="ddl" role="listbox" id="${esc(from.id)}-p" aria-label="${esc(name)}"></div><p class="ddn" role="status"></p>`;
    wrap.append(pop); dd.i = Math.max(0, dd.items.findIndex(x => x.on)); if (kind === 'cb') dd.i = -1; drawList(true);
  }
  if (pop.showPopover) { pop.popover = 'manual'; pop.showPopover(); }
  placeDD(); markDD();
  if (dd.find && matchMedia('(hover: hover)').matches) $('.ddq input', pop).focus({ preventScroll: true });
  if (kind === 'dt') $('[tabindex="0"]', pop)?.focus({ preventScroll: true });
  showOpt();
}
function closeDD(back) { if (!dd) return false; const d = dd; dd = null; try { d.pop.hidePopover?.(); } catch { } d.pop.remove(); d.from.setAttribute('aria-expanded', 'false'); d.from.removeAttribute('aria-activedescendant'); $('[data-dtx]', d.wrap)?.setAttribute('aria-expanded', 'false'); if (back && d.from.isConnected) d.from.focus({ preventScroll: true }); return true; }
function placeDD() {
  if (!dd) return; const p = dd.pop, r = dd.wrap.getBoundingClientRect(); if (!dd.wrap.isConnected || !r.width || r.bottom < 0 || r.top > innerHeight) return closeDD();
  p.style.minWidth = dd.kind === 'dt' ? '' : Math.min(innerWidth - 16, Math.max(r.width, dd.find ? 230 : 0)) + 'px';
  const below = innerHeight - r.bottom - 14, above = r.top - 14, L = $('.ddl', p); if (L) L.style.maxHeight = ''; const h = p.offsetHeight, up = h > below && above > below, room = up ? above : below;
  if (L && h > room) L.style.maxHeight = Math.max(110, L.offsetHeight - (h - room)) + 'px';
  p.style.left = Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, r.left)) + 'px'; p.style.top = Math.max(8, Math.min(innerHeight - p.offsetHeight - 8, up ? r.top - p.offsetHeight - 6 : r.bottom + 6)) + 'px';
}
function drawList(first) {
  const L = dd.shown = matching(dd.items, dd.q), P = $('.ddl', dd.pop), N = $('.ddn', dd.pop); if (!first) dd.i = dd.kind === 'cb' && !dd.q ? -1 : L.length ? 0 : -1; if (dd.i >= SHOW_MOST) dd.i = 0;
  P.innerHTML = L.slice(0, SHOW_MOST).map((x, i) => `<div role="option" id="${esc(dd.from.id)}-o${i}" data-i="${i}" data-v="${esc(x.v)}" aria-selected="${!!x.on}"${i === dd.i ? ' class="at"' : ''}><span class="grow">${dd.q ? marked(x.t, dd.q) : esc(x.t)}</span>${x.n ? `<small>${esc(x.n)}</small>` : ''}${dd.kind === 'sel' ? ic('check') : ''}</div>`).join('');
  P.hidden = !L.length; N.textContent = !L.length ? dd.items.length ? `Nothing matches “${dd.q.trim()}”` : 'No suggestions yet' : L.length > SHOW_MOST ? `Showing ${SHOW_MOST} of ${F.n(L.length)}. Type to narrow it down.` : ''; N.hidden = !N.textContent; markDD();
}
/* A redraw of the page resets attributes, so the open state is written again after each one. */
function markDD() { if (!dd) return; const id = dd.i >= 0 && dd.kind !== 'dt' ? `${dd.from.id}-o${dd.i}` : null; (dd.kind === 'dt' ? $('[data-dtx]', dd.wrap) : dd.from).setAttribute('aria-expanded', 'true'); for (const e of [dd.from, $('.ddq input', dd.pop)]) if (e && dd.kind !== 'dt') id ? e.setAttribute('aria-activedescendant', id) : e.removeAttribute('aria-activedescendant'); }
function showOpt() { const e = dd && $('.at', dd.pop), P = dd && $('.ddl', dd.pop); if (!e) return; const a = e.offsetTop - P.offsetTop; if (a < P.scrollTop) P.scrollTop = a; else if (a + e.offsetHeight > P.scrollTop + P.clientHeight) P.scrollTop = a + e.offsetHeight - P.clientHeight; }
function moveOpt(i) { const n = Math.min(dd.shown.length, SHOW_MOST); if (!n) return; dd.i = (i + n) % n; $('.at', dd.pop)?.classList.remove('at'); $(`[data-i="${dd.i}"]`, dd.pop)?.classList.add('at'); markDD(); showOpt(); }
const say = (el, ...names) => names.forEach(n => el.dispatchEvent(new Event(n, { bubbles: true })));
function chooseOpt(i) { const x = dd.shown[i]; if (!x) return; const { kind, wrap, from } = dd; closeDD(true); if (kind === 'sel') { const s = $('select', wrap); if (s.value === x.v) return; s.value = x.v; syncDD(); say(s, 'change'); } else { from.value = x.v; say(from, 'input', 'change'); } }

/* ---------- calendar ---------- */
function drawCal() {
  const D_ = new Date(dd.day * 864e5), y = D_.getUTCFullYear(), m = D_.getUTCMonth(), one_ = Date.UTC(y, m, 1) / 864e5, lead = (new Date(one_ * 864e5).getUTCDay() + 6) % 7, len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), now = E.today(), on = E.toDay(dd.from.value), W_ = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  dd.pop.innerHTML = `<div class="row apart"><button type="button" class="btn plain icon sm" data-cal="m-1" aria-label="Previous month">${ic('chevron-left')}</button><strong aria-live="polite">${D_.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</strong><button type="button" class="btn plain icon sm" data-cal="m1" aria-label="Next month">${ic('chevron-right')}</button></div><table role="grid"><thead><tr>${W_.map(d => `<th scope="col" abbr="${d}">${d.slice(0, 2)}</th>`).join('')}</tr></thead><tbody>${Array.from({ length: Math.ceil((lead + len) / 7) }, (_, r) => `<tr>${W_.map((_, c) => { const n = r * 7 + c - lead, d = one_ + n; return n < 0 || n >= len ? '<td></td>' : `<td aria-selected="${d === on}"><button type="button" data-cal="d${d}" tabindex="${d === dd.day ? 0 : -1}" aria-label="${esc(new Date(d * 864e5).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }))}"${d === now ? ' aria-current="date"' : ''}>${n + 1}</button></td>`; }).join('')}</tr>`).join('')}</tbody></table><div class="row apart"><button type="button" class="btn plain sm" data-cal="d${now}">Today</button><button type="button" class="btn plain sm" data-cal="x">Close</button></div>`;
}
const addMonths = (d, n) => { const a = new Date(d * 864e5), last_ = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + n + 1, 0)).getUTCDate(); return Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + n, Math.min(a.getUTCDate(), last_)) / 864e5; };
function calAct(a) { if (a === 'x') return closeDD(true); if (a[0] === 'm') { dd.day = addMonths(dd.day, +a.slice(1)); drawCal(); placeDD(); return $(`[data-cal="${a}"]`, dd.pop).focus(); } const { from } = dd; from.value = ddmm(+a.slice(1)); closeDD(true); say(from, 'input', 'change'); }

/* ---------- after every redraw ---------- */
const fill = r => r.style.setProperty('--p', `${100 * (r.value - r.min) / ((r.max - r.min) || 1)}%`);
function syncDD() {
  $$('.dd>select').forEach(s => { const t = $('.ddt', s.parentNode), o = s.selectedOptions[0], x = o ? o.textContent : ''; if (t.textContent !== x) t.textContent = x; t.classList.toggle('ph', !!o && !o.value && /^(Choose|Pick|Select)/.test(x)); });
  $$('input[type=range]').forEach(fill); if (!dd) return; if (!dd.pop.isConnected || dd.from.matches(':disabled,[aria-disabled=true]')) return closeDD();
  if (dd.kind === 'sel') { const L = itemsOf(dd), k = L.map(x => x.v + x.t + x.on).join('|'); if (k !== dd.items.map(x => x.v + x.t + x.on).join('|')) { dd.items = L; drawList(); } } markDD(); placeDD();
}

/* ---------- mouse, touch and keys ---------- */
document.addEventListener('pointerdown', e => { if (dd && !dd.wrap.contains(e.target)) closeDD(); if (e.target.closest('.ddl,.ddx')) e.preventDefault(); }, true);
document.addEventListener('click', e => {
  const t = e.target, o = t.closest?.('.ddl [role=option]'), c = t.closest?.('[data-cal]'), b = t.closest?.('[data-dd],[data-cbx],[data-dtx],[data-clear]'); if (!o && !c && !b) { if (t.closest?.('.ddp')) e.stopPropagation(); return; } e.preventDefault(); e.stopPropagation();
  if (o) return chooseOpt(+o.dataset.i); if (c) return calAct(c.dataset.cal); if (b.disabled) return;
  if (b.dataset.clear) { const i = document.getElementById(b.dataset.clear); i.value = ''; say(i, 'input'); return i.focus(); }
  const w = b.closest('.dd'); if (dd && dd.wrap === w) return closeDD(true); const k = b.dataset.dd ? 'sel' : b.dataset.cbx ? 'cb' : 'dt'; if (k === 'cb') $('input', w).focus(); openDD(w, k, { all: 1 });
}, true);
document.addEventListener('pointermove', e => { const o = dd && e.target.closest?.('.ddl [role=option]'); if (o && +o.dataset.i !== dd.i) { dd.i = +o.dataset.i; $('.at', dd.pop)?.classList.remove('at'); o.classList.add('at'); markDD(); } });
document.addEventListener('input', e => {
  const t = e.target; if (t.type === 'range') fill(t); if (t.closest?.('.ddq')) { e.stopPropagation(); dd.q = t.value; drawList(); return placeDD(); }
  if (t.dataset?.cb && e.isTrusted) { if (!dd || dd.from !== t) openDD(t.closest('.dd'), 'cb'); else { dd.q = t.value; drawList(); placeDD(); } if (dd && !dd.shown.length) closeDD(); }
}, true);
document.addEventListener('change', e => { if (e.target.closest?.('.ddq')) e.stopPropagation(); }, true);
let typed = '', typedAt = 0;
document.addEventListener('keydown', e => {
  const t = e.target, w = t.closest?.('.dd'), k = e.key, stop = () => { e.preventDefault(); e.stopPropagation(); };
  if (!dd) {
    if (!w || e.ctrlKey || e.metaKey) return; if (t.dataset.dd && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(k)) { stop(); return openDD(w, 'sel'); }
    if (t.dataset.cb && k === 'ArrowDown') { stop(); openDD(w, 'cb'); return moveOpt(0); } if (t.dataset.dt && k === 'ArrowDown') { stop(); return openDD(w, 'dt'); }
    if (t.dataset.dd && k.length === 1 && !e.altKey) { stop(); openDD(w, 'sel'); if (dd) typeTo(k); } return;
  }
  if (k === 'Escape') { stop(); return closeDD(true); }
  if (dd.kind === 'dt') { if (k === 'Tab') { const L = $$('button', dd.pop).filter(b => b.tabIndex === 0), i = L.indexOf(t); stop(); return L[(i + (e.shiftKey ? -1 : 1) + L.length) % L.length].focus(); } const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -((new Date(dd.day * 864e5).getUTCDay() + 6) % 7), End: 6 - ((new Date(dd.day * 864e5).getUTCDay() + 6) % 7) }[k], page = { PageUp: -1, PageDown: 1 }[k]; if (t.closest('td') && (by !== undefined || page)) { stop(); dd.day = page ? addMonths(dd.day, page * (e.shiftKey ? 12 : 1)) : dd.day + by; drawCal(); placeDD(); $('td [tabindex="0"]', dd.pop).focus(); } return; }
  if (k === 'Tab') { closeDD(true); return; } if (k === 'ArrowDown' || k === 'ArrowUp') { stop(); return moveOpt(dd.i < 0 ? (k === 'ArrowDown' ? 0 : -1) : dd.i + (k === 'ArrowDown' ? 1 : -1)); }
  if (k === 'PageDown' || k === 'PageUp') { stop(); return moveOpt(Math.max(0, Math.min(Math.min(dd.shown.length, SHOW_MOST) - 1, dd.i + (k === 'PageDown' ? 8 : -8)))); }
  if (dd.kind === 'sel' && !dd.q && (k === 'Home' || k === 'End')) { stop(); return moveOpt(k === 'Home' ? 0 : -1); }
  if (k === 'Enter') { if (dd.i >= 0) { stop(); chooseOpt(dd.i); } else { if (dd.kind === 'sel') stop(); closeDD(); } return; }
  if (t.dataset.dd && k === ' ' && !typed) { stop(); return chooseOpt(dd.i); }
  if (t.dataset.dd && k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { stop(); typeTo(k); }
}, true);
function typeTo(k) { const s = $('.ddq input', dd.pop); if (s) { s.focus(); s.value += k; dd.q = s.value; drawList(); return placeDD(); } if (Date.now() - typedAt > 700) typed = ''; typedAt = Date.now(); typed += plain(k); setTimeout(() => { if (Date.now() - typedAt >= 690) typed = ''; }, 700); const i = dd.shown.findIndex(x => plain(x.t).startsWith(typed)); if (i >= 0) moveOpt(i); }
document.addEventListener('focusin', e => { if (dd && !dd.wrap.contains(e.target)) closeDD(); });
addEventListener('scroll', e => { if (dd && !dd.pop.contains(e.target)) placeDD(); }, true); addEventListener('resize', placeDD);

/* One Filter button, and a chip for each filter in use. L = [key, label, value, options]; the first option means none. */
const filterBar = (k, search, L) => {
  const none = o => String(pairOf(o[0])[0]), on = L.filter(([, , v, o]) => v && String(v) !== none(o)), open = U.fopen === k;
  return `<div class="filters inset">${search}<span class="fbox">${btn('Filter', 'fopen', { arg: k, icon: 'filter', expanded: open })}${open ? `<div class="fpanel" role="group" aria-label="Filters">${L.map(([f, l, v, o]) => field(l, sel('f-' + f, v, o, { ch: 'filter', arg: k + ':' + f }), { id: 'f-' + f })).join('')}<div class="row">${btn('Clear all', 'clearfilter', { arg: k, kind: 'plain', sm: 1, disabled: !on.length })}${btn('Done', 'fopen', { arg: k, sm: 1 })}</div></div>` : ''}</span>${on.map(([f, l, v, o]) => { const t = pairOf(o.find(x => String(pairOf(x)[0]) === String(v)) || v)[1]; return `<span class="chip" data-k="${f}"><span>${esc(t)}</span><button type="button" data-do="unfilter" data-arg="${k}:${f}" aria-label="Remove the filter ${esc(l)}: ${esc(t)}">${ic('x')}</button></span>`; }).join('')}</div>`;
};
