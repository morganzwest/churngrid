/* Shared interface pieces: formatting, icons, rendering, dialogs, menus, code. */
'use strict';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (n, c = '') => `<svg class="ic ${c}" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">${ICONS[n] || ''}</svg>`;
const LOGO = `<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor">${[[3, 8], [9, 8], [3, 14], [9, 14], [15, 14], [3, 2], [9, 2]].map(([x, y]) => `<rect x="${x}" y="${y + 1}" width="5" height="5" rx="1.2"/>`).join('')}</g><rect x="17" y="2" width="5" height="5" rx="1.2" fill="#ff7a59"/></svg>`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const plural = (n, one, many) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many || one + 's'}`;
/* "an account", "a client" */
const an = s => `${/^(?!(eu|one|once|un[ai]|us[ei]|ut[ei]))[aeiou]|^(hour|honest|heir)/i.test(s) ? 'an' : 'a'} ${s}`;
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
/* "Lost" for "were lost", as a heading or about one record */
const pastAlone = s => cap(s.replace(/^(were|was) /, ''));
const F = {
  n: v => v === null || v === undefined || Number.isNaN(v) ? '–' : Math.round(v).toLocaleString('en-GB'),
  gbp: v => v === null || v === undefined || Number.isNaN(v) ? '–' : (v < 0 ? '-' : '') + '£' + Math.abs(Math.round(v)).toLocaleString('en-GB'),
  k: v => v >= 1e6 ? `£${(v / 1e6).toFixed(1)}m` : v >= 1e4 ? `£${Math.round(v / 1e3)}k` : F.gbp(v),
  pct: v => v === null || v === undefined || Number.isNaN(v) ? '–' : v === 0 ? '0%' : v === 1 ? '100%' : v < 0.01 ? 'under 1%' : v > 0.99 ? 'over 99%' : Math.round(v * 100) + '%',
  pct1: v => (v * 100).toFixed(1) + '%',
  day: d => d === null || d === undefined ? '–' : new Date(d * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
  month: d => new Date(d * 864e5).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
  at: t => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
  ago: t => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? plural(Math.round(s / 60), 'minute') + ' ago' : s < 86400 ? plural(Math.round(s / 3600), 'hour') + ' ago' : s < 86400 * 45 ? plural(Math.round(s / 86400), 'day') + ' ago' : F.at(t).split(',')[0]; },
  fact: (f, v) => { if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) return 'unknown'; if (f.kind === 'cat') return String(v); if (f.kind === 'yes') return v ? 'yes' : 'no'; const d = Math.abs(v) < 10 && v % 1 ? v.toFixed(1) : Math.round(v).toLocaleString('en-GB'); return { gbp: '£' + (Math.abs(v) < 100 && v % 1 ? v.toFixed(2) : Math.round(v).toLocaleString('en-GB')), months: d + (d === '1' ? ' month' : ' months'), days: d + (d === '1' ? ' day' : ' days'), hours: d + ' hours', years: d + ' years', share: Math.round(v * 100) + '%' }[f.unit] || d; }
};

/* ---------- controls ---------- */
const attr = o => Object.entries(o).map(([k, v]) => v === false || v === null || v === undefined ? '' : v === true ? ` ${k}` : ` ${k}="${esc(v)}"`).join('');
function btn(text, act, o = {}) { // o: arg, kind, icon, sm, disabled, why, submit
  const locked = act && !may(act), off = o.disabled || locked;
  return `<button type="${o.submit ? 'submit' : 'button'}" class="btn ${o.kind || ''} ${o.sm ? 'sm' : ''} ${text ? '' : 'icon'}"${attr({ 'data-do': o.submit ? null : act, 'data-arg': o.arg, 'aria-disabled': off ? 'true' : null, 'aria-label': o.label, 'aria-haspopup': o.menu ? 'menu' : null, 'aria-expanded': o.expanded === undefined ? null : String(o.expanded), title: locked ? `Your role (${roleName()}) cannot do this` : o.why || o.label })}>${o.icon ? ic(o.icon, o.busy ? 'spin' : '') : ''}${text ? `<span>${esc(text)}</span>` : ''}</button>`;
}
const link = (text, act, arg) => `<button type="button" class="link" data-do="${act}" data-arg="${esc(arg ?? '')}">${esc(text)}</button>`;
const badge = (t, tone = '', icon) => `<span class="badge ${tone}${t === '' ? ' only' : ''}">${icon ? ic(icon) : ''}${esc(t)}</span>`;
const box = (tone, icon, html) => `<div class="box ${tone}">${ic(icon)}<div>${html}</div></div>`;
const card = (title, desc, body, actions = '', cls = '') => `<section class="card ${cls}">${title ? `<header><div><h2>${title}</h2>${desc ? `<p>${desc}</p>` : ''}</div>${actions ? `<div class="row">${actions}</div>` : ''}</header>` : ''}${body}</section>`;
const head = (title, desc, actions = '', crumb = '') => `<div class="head"><div>${crumb ? `<div class="crumb">${crumb}</div>` : ''}<h1 tabindex="-1">${title}</h1>${desc ? `<p>${desc}</p>` : ''}</div>${actions ? `<div class="row">${actions}</div>` : ''}</div>`;
const empty = (icon, title, text, actions = '') => `<div class="empty">${ic(icon)}<p class="title">${title}</p><p>${text}</p><div class="row" style="justify-content:center">${actions}</div></div>`;
const field = (lab, input, o = {}) => `<div class="f ${o.wide ? 'wide' : ''}"><label class="lab" for="${o.id}">${lab}</label>${input}${o.hint ? `<p class="hint">${o.hint}</p>` : ''}${o.err ? `<p class="err" id="${o.id}-e" role="alert">${esc(o.err)}</p>` : ''}</div>`;
const inp = (id, value, o = {}) => `<input${attr({ id, name: o.name || id, value: value ?? '', type: o.type || 'text', placeholder: o.ph, 'aria-invalid': o.err ? 'true' : null, 'aria-describedby': o.err ? id + '-e' : null, 'data-in': o.in, 'data-arg': o.arg, inputmode: o.mode, readonly: !!o.readonly, disabled: !!o.disabled, min: o.min, max: o.max, step: o.step, 'aria-label': o.label, autocomplete: 'off', maxlength: o.maxlength || 200 })}>`;
const sw = (act, arg, on, label) => `<input type="checkbox" role="switch" class="sw" data-ch="${act}" data-arg="${esc(arg)}" aria-label="${esc(label)}"${on ? ' checked' : ''}${may(act) ? '' : ` aria-disabled="true" title="Your role (${esc(roleName())}) cannot do this"`}>`;
const tabs = (key, items, cur) => `<div class="tabs" role="tablist">${items.map(([k, t]) => `<button type="button" role="tab" aria-selected="${k === cur}" tabindex="${k === cur ? 0 : -1}" data-do="tab" data-arg="${key}:${k}">${esc(t)}</button>`).join('')}</div>`;
const seg = (key, items, cur) => `<div class="seg" role="group">${items.map(([k, t]) => `<button type="button" aria-pressed="${String(k) === String(cur)}" data-do="tab" data-arg="${key}:${k}">${esc(t)}</button>`).join('')}</div>`;
/* key figures in one line, for pages where the list matters more */
const strip = L => `<div class="strip">${L.filter(Boolean).map(([v, t]) => `<span><b>${v}</b> ${t}</span>`).join('')}</div>`;
const kv = o => `<dl class="kv">${o.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
const hash = h => `<code title="${esc(h)}">${esc(String(h).slice(0, 12))}</code>`;
/* table(cols, rows): cols = [title, cell(row), {num, l, sort, stay}]. Buttons at the end of a row wait for the pointer unless stay */
function table(cols, rows, o = {}) {
  const last = cols.at(-1), acts = rows.length && last[0] === '' && !last[2]?.stay && rows.some(r => last[1](r).includes('class="btn'));
  return `<div class="scroll"><table class="${o.cards === false ? '' : 'cards'} ${o.dense ? 'dense' : ''}"><thead><tr>${cols.map(([t, , c = {}], i) => { const s = c.sort && o.sort, on = s && o.sort.key === c.sort; return `<th scope="col" class="${c.num ? 'num' : ''}"${on ? ` aria-sort="${o.sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}>${s ? `<button type="button" data-do="sort" data-arg="${o.sort.name}:${c.sort}">${t}${on ? (o.sort.dir > 0 ? ' ↑' : ' ↓') : ''}</button>` : t || `<span class="sr">${i ? 'Actions' : 'Name'}</span>`}</th>`; }).join('')}</tr></thead><tbody>${rows.map(r => `<tr${o.row ? ` class="click" ${o.row(r)}` : ''}>${cols.map(([t, f, c = {}], i) => `<td class="${c.num ? 'num' : c.wide ? 'wide' : acts && i === cols.length - 1 ? 'acts' : ''}" data-l="${i === 0 || c.l === '' ? '' : esc(c.l || (t.includes('<') ? '' : t))}">${f(r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const pager = (key, page, size, total) => total > size ? `<div class="pager"><span>${F.n(page * size + 1)} to ${F.n(Math.min(total, (page + 1) * size))} of ${F.n(total)}</span><span class="row">${btn('Previous', 'page', { arg: key + ':-1', sm: 1, disabled: !page })}${btn('Next', 'page', { arg: key + ':1', sm: 1, disabled: (page + 1) * size >= total })}</span></div>` : '';

/* ---------- code, always highlighted ---------- */
const LANG = {
  json: [[/"(?:\\.|[^"\\])*"(?=\s*:)/y, 'p'], [/"(?:\\.|[^"\\])*"/y, 's'], [/-?\d+(?:\.\d+)?(?:e-?\d+)?/y, 'n'], [/\b(?:true|false|null)\b/y, 'l']],
  bash: [[/#.*/y, 'c'], [/"(?:\\.|[^"\\])*"|'[^']*'/y, 's'], [/\$\w+/y, 'p'], [/\b(?:curl|export|echo)\b/y, 'f'], [/(?<=\s)-{1,2}[\w-]+/y, 'k'], [/https?:\S+/y, 's']],
  python: [[/#.*/y, 'c'], [/f?"(?:\\.|[^"\\])*"/y, 's'], [/\b(?:import|from|def|return|for|in|if|else|with|as|print)\b/y, 'k'], [/\b(?:True|False|None)\b/y, 'l'], [/\b\d+(?:\.\d+)?\b/y, 'n'], [/\b\w+(?=\()/y, 'f']],
  js: [[/\/\/.*/y, 'c'], [/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/y, 's'], [/\b(?:const|let|await|async|return|import|from|if|else|new|function)\b/y, 'k'], [/\b(?:true|false|null)\b/y, 'l'], [/\b\d+(?:\.\d+)?\b/y, 'n'], [/\b\w+(?=\()/y, 'f'], [/\b\w+(?=:)/y, 'p']]
};
function hl(src, lang) { const rules = LANG[lang] || []; let out = '', i = 0, plain = ''; const flush = () => { out += esc(plain); plain = ''; }; while (i < src.length) { let hit = null; for (const [re, c] of rules) { re.lastIndex = i; const m = re.exec(src); if (m && m[0]) { hit = [m[0], c]; break; } } if (hit) { flush(); out += `<span class="t-${hit[1]}">${esc(hit[0])}</span>`; i += hit[0].length; } else if (/\w/.test(src[i])) { const w = /\w+/y; w.lastIndex = i; const m = w.exec(src)[0]; plain += m; i += m.length; } else plain += src[i++]; } flush(); return out; }
const code = (src, lang = 'json') => `<div class="codebox"><pre class="code" tabindex="0"><code>${hl(src, lang)}</code></pre>${btn('', 'copy', { icon: 'copy', sm: 1, label: 'Copy', arg: src })}</div>`;
async function copyText(t) { try { await navigator.clipboard.writeText(t); } catch { const a = document.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;opacity:0'; document.body.append(a); a.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { } a.remove(); if (!ok) return toast('Your browser blocked copying. Select the text and copy it instead.', 'bad'); } toast('Copied'); }

/* ---------- morph: update the page without losing focus, scroll or typing ---------- */
function morph(el, html) { const t = document.createElement('template'); t.innerHTML = html; kids(el, t.content); }
function kids(a, b) { let x = a.firstChild, y = b.firstChild; while (y) { const ny = y.nextSibling; if (!x) a.append(y); else { const nx = x.nextSibling; if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName || (x.id || '') !== (y.id || '') || (x.dataset && x.dataset.k !== y.dataset.k)) x.replaceWith(y); else if (x.nodeType === 3) { if (x.data !== y.data) x.data = y.data; } else if (x.nodeType === 1) one(x, y); x = nx; } y = ny; } while (x) { const n = x.nextSibling; if (!x.classList?.contains('ddp')) x.remove(); x = n; } }
function one(x, y) {
  const form = /^(INPUT|TEXTAREA|SELECT)$/.test(x.nodeName), ov = x.getAttribute('value'), oc = x.hasAttribute('checked'), oh = x.nodeName === 'INPUT' ? '' : form ? x.innerHTML : '';
  for (const { name, value } of [...y.attributes]) if (x.getAttribute(name) !== value) x.setAttribute(name, value);
  for (const { name } of [...x.attributes]) if (!y.hasAttribute(name) && !(name === 'open' && x.nodeName === 'DETAILS')) x.removeAttribute(name);
  if (x.nodeName === 'INPUT') { if (y.getAttribute('value') !== ov && y.getAttribute('value') !== x.value) x.value = y.getAttribute('value') ?? ''; if (/checkbox|radio/.test(x.type)) x.checked = y.hasAttribute('checked') !== oc ? y.hasAttribute('checked') : x.dataset.ch ? y.hasAttribute('checked') : x.checked; return; }
  if (x.nodeName === 'TEXTAREA') { if (y.textContent !== x.textContent) { x.textContent = y.textContent; x.value = y.textContent; } return; }
  if (x.nodeName === 'SELECT') { if (oh !== y.innerHTML) { x.innerHTML = y.innerHTML; } else if (x.dataset.ch) { const s = [...y.options].find(o => o.hasAttribute('selected')); if (s) x.value = s.value; } return; }
  if (x.hasAttribute('data-chart')) return;
  kids(x, y);
}

/* ---------- toast, tooltip, menu, dialog ---------- */
function toast(text, tone = 'ok') { const d = document.createElement('div'); d.className = 'toast'; d.innerHTML = ic(tone === 'bad' ? 'circle-alert' : 'circle-check') + `<span>${esc(text)}</span>`; $('#toasts').append(d); while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove(); setTimeout(() => d.remove(), tone === 'bad' ? 7000 : 4200); }
const tip = { show(html, x, y) { const t = $('#tip'); t.innerHTML = html; t.hidden = false; const r = t.getBoundingClientRect(); t.style.left = Math.max(8, Math.min(innerWidth - r.width - 8, x + 12)) + 'px'; t.style.top = (y + 16 + r.height > innerHeight ? y - r.height - 10 : y + 16) + 'px'; }, hide() { $('#tip').hidden = true; } };
/* What cannot be used can still be reached, and says why when it is pressed */
const barred = el => { if (el?.getAttribute('aria-disabled') !== 'true') return false; if (el.title && el.title !== el.getAttribute('aria-label')) toast(el.title, 'bad'); return true; };
document.addEventListener('click', e => { if (!barred(e.target.closest?.('[aria-disabled=true]'))) return; e.preventDefault(); e.stopImmediatePropagation(); }, true);
/* The focus is never nowhere: when what held it goes, the dialog or the heading of the page has it */
let held = null;
document.addEventListener('focusin', e => { held = e.target; });
document.addEventListener('pointerdown', () => { held = null; }, true);
new MutationObserver(() => { if (!held || held.isConnected) return; held = null; requestAnimationFrame(() => { if (document.activeElement === document.body) ($('.dialog') ?? $('h1'))?.focus({ preventScroll: true }); }); }).observe(document.body, { childList: true, subtree: true });
let menuFrom = null;
function openMenu(from, html) { closeMenu(); const m = document.createElement('div'); m.className = 'menu'; m.setAttribute('role', 'menu'); m.innerHTML = html; document.body.append(m); const r = from.getBoundingClientRect(), q = m.getBoundingClientRect(); m.style.left = Math.max(8, Math.min(innerWidth - q.width - 8, r.left)) + 'px'; m.style.top = Math.max(8, r.bottom + 6 + q.height > innerHeight ? Math.max(8, r.top - q.height - 6) : r.bottom + 6) + 'px'; menuFrom = from; from.setAttribute('aria-expanded', 'true'); $('button', m)?.focus(); }
function closeMenu(back) { const m = $('.menu'); if (!m) return false; m.remove(); menuFrom?.setAttribute('aria-expanded', 'false'); if (back) menuFrom?.focus(); return true; }
const mi = (text, act, arg, icon, extra = '') => `<button type="button" role="menuitem" data-do="${act}" data-arg="${esc(arg ?? '')}"${may(act) ? '' : ' aria-disabled="true" title="Your role cannot do this"'}>${icon ? ic(icon) : ''}<span>${esc(text)}${extra}</span></button>`;
