{
  // name, account manager, monthly fee, chance of leaving in percent, change in points
  const CLIENTS = [['Fernhill Water', 'Marta Ellis', 4200, 71, 12], ['Tidewell Payroll', 'Tom Ashdown', 1850, 58, 4], ['Larkspur Studios', 'Priya Nair', 960, 46, -3], ['Harbour IT Support', 'Marta Ellis', 3100, 33, 0], ['Oakmere Dental', 'Owen Carter', 720, 24, 6], ['Bramley Logistics', 'Lena Fischer', 5400, 17, -8], ['Copperfield Legal', 'Sam Doyle', 2250, 9, -1], ['Kestrel Interiors', 'Zoë Hart', 640, 4, 0]];
  const PEOPLE = ['Everyone', 'Marta Ellis', 'Tom Ashdown', 'Priya Nair', 'Owen Carter', 'Lena Fischer', 'Sam Doyle', 'Zoë Hart'];
  const band = p => p >= 40 ? ['High', 'bad', 'r4'] : p >= 20 ? ['Watch', 'warn', 'r2'] : ['Low', 'ok', 'r0'];
  const risk = p => `<span class="risk"><i class="${band(p)[2]}"></i>${p}%</span>`;
  const trend = c => c ? `<span class="trend ${c > 0 ? 'up' : 'down'}">${c > 0 ? '+' : '−'}${Math.abs(c)}</span>` : '<span class="trend">0</span>';
  const acts = r => `${b('', { sm: 1, kind: 'plain', icon: 'message', label: `Add a note on ${r[0]}` })}${b('', { sm: 1, kind: 'plain', icon: 'approver', label: `Assign ${r[0]}` })}${btn('', 'menu', { sm: 1, kind: 'plain', icon: 'ellipsis', label: `More for ${r[0]}`, menu: 1 })}`;
  const clients = (rows, o = {}) => table([
    ['Client', r => `<span class="name">${r[0]}</span>`],
    ...(o.short ? [] : [['Account manager', r => r[1]], ['Monthly fee', r => F.gbp(r[2]), { num: 1 }]]), ['Chance', r => risk(r[3])],
    ...(o.short ? [] : [['30 days', r => trend(r[4]), { num: 1 }]]),
    ['Risk', r => badge(band(r[3])[0], band(r[3])[1])], ...(o.short ? [] : [['', acts]])], rows, { cards: false });
  const b = (t, o = {}) => btn(t, 'demo', o);
  const row = (name, html) => `<div class="kit"><h3>${name}</h3><div class="row">${html}</div></div>`;
  const check = (type, text, on, off, cls = '') => `<label class="check"><input type="${type}" ${cls ? 'role="switch" class="sw"' : ''}${type === 'radio' ? ' name="who"' : ''}${on ? ' checked' : ''}${off ? ' disabled' : ''}><span>${text}</span></label>`;
  const kpis = l => `<div class="kpis">${l.map(([k, v, d]) => `<div><div class="k">${k}</div><div class="v">${v}</div><div class="d">${d}</div></div>`).join('')}</div>`;
  const section = (id, title, text, html) => `<section id="${id}"><h2>${title}</h2><p>${text}</p>${html}</section>`;
  // the same Filter button and chips as the product, over the example clients
  globalThis.U = { fopen: '' };
  const set = { a: { q: '', m: '', r: '' }, p: { q: '', m: '', r: 'High' } };
  const bar = k => filterBar(k, searchBox(k + 'q', set[k].q, { ph: 'Find a client', label: 'Find a client' }), [['m', 'Account manager', set[k].m || 'Everyone', PEOPLE], ['r', 'Risk', set[k].r || 'Any risk', ['Any risk', 'High', 'Watch', 'Low']]]);
  const found = k => CLIENTS.filter(c => plain(c[0]).includes(plain(set[k].q)) && (!set[k].m || c[1] === set[k].m) && (!set[k].r || band(c[3])[0] === set[k].r));
  const list = k => { const L = found(k); return L.length ? clients(L, { short: k === 'p' }) + (k === 'a' ? `<div class="pager"><span>${L.length === CLIENTS.length ? '1 to 8 of 412' : `${L.length} of the 8 shown`}</span><span class="row">${b('Previous', { sm: 1, disabled: 1 })}${b('Next', { sm: 1 })}</span></div>` : '') : empty('search', 'No clients match', 'Take a filter off to see more.'); };
  const listing = k => `<section class="card flush"><div data-bar="${k}">${bar(k)}</div><div data-list="${k}">${list(k)}</div></section>`;
  const relist = (k, all) => { if (all) $(`[data-bar=${k}]`).innerHTML = bar(k); $(`[data-list=${k}]`).innerHTML = list(k); paintAll(); };
  const grid = `<div class="grid">${Array.from({ length: 60 }, (_, i) => { const p = Math.round(78 * Math.exp(-i / 14)) + (i * 7 % 5); return `<button type="button" class="r${p >= 60 ? 4 : p >= 40 ? 3 : p >= 20 ? 2 : p >= 10 ? 1 : 0}" data-tip="Client ${i + 1}|${p}% chance of leaving" aria-label="Client ${i + 1}, ${p}%"></button>`; }).join('')}</div>`;

  const NAV = [['Work', [['Overview', 'overview'], ['Clients', 'users', 1], ['Actions', 'tasks']]], ['Data', [['Sources', 'database'], ['Data map', 'flow']]], ['Model', [['Versions', 'branch'], ['Reports', 'file']]], ['Record', [['Audit trail', 'trail']]]];
  const app = `<div class="app"><div class="side"><div class="brand">${LOGO}<span>ChurnGrid</span></div><button type="button" class="wsbtn" data-do="menu"><span class="grow"><b>UK clients</b><small>Harbour IT Support</small></span>${ic('chevrons-up-down')}</button><nav aria-label="Example menu">${NAV.map(([h, l]) => `<h4>${h}</h4>${l.map(([t, i, on]) => `<a href="#top" data-do="demo"${on ? ' aria-current="page"' : ''}>${ic(i)}<span>${t}</span></a>`).join('')}`).join('')}</nav></div>
    <div class="in"><div class="head"><div><h2>Clients</h2><p>412 clients, scored this morning at 06:00.</p></div><div class="row">${b('Download', { icon: 'download' })}${b('Plan actions', { kind: 'primary', icon: 'plus' })}</div></div>
    ${strip([['23', 'at high risk'], ['£38,400', 'a month at risk'], ['61%', 'kept after contact']])}
    ${listing('a')}</div></div>`;

  const swatch = (n, v) => `<div><i style="background:var(--${v})"></i>${n}<br><code data-colour="${v}"></code></div>`;
  const looks = `<div class="two"><section class="card"><header><div><h2>Colours</h2><p>Grey does nearly all the work. Every pair of text and ground can be read in both themes.</p></div></header><div class="sw_">${[['Page', 'bg'], ['Card', 'card'], ['Line', 'line'], ['Quiet text', 'muted'], ['Text and main button', 'ink'], ['Links and choices', 'accent'], ['Good', 'ok'], ['Careful', 'warn'], ['Failed', 'bad'], ['Note', 'info']].map(x => swatch(...x)).join('')}</div></section>
    <div class="stackg"><section class="card"><header><div><h2>Risk scale</h2><p>One claret scale, from pale to dark. It is used for nothing else.</p></div></header><div class="rampx">${['Under 10%', '10%', '20%', '40%', '60%+'].map((t, i) => `<div style="background:var(--r${i});color:var(--t${i})">${t}</div>`).join('')}</div><div style="margin-top:12px">${grid}</div><p class="hint">One square for each client. Point at one to read it.</p></section>
    <section class="card"><header><div><h2>Icons</h2><p>IBM Carbon, 16 pixels, with square ends. One icon for one meaning.</p></div></header><div class="icons">${Object.keys(ICONS).filter(i => i !== 'busy').map(i => `<span title="${i}">${ic(i)}</span>`).join('')}</div></section></div>
    <section class="card"><header><div><h2>Type</h2><p>Hanken Grotesk for everything, Space Mono for code.</p></div></header><div class="types">${[['Page title', 'font-size:21px;font-weight:600;letter-spacing:-.012em', 'Clients at risk'], ['Card title', 'font-size:15.5px;font-weight:600', 'Why this score'], ['Text', 'font-size:14px', 'Fernhill Water opened fewer tickets this quarter.'], ['Quiet', 'font-size:13px;color:var(--muted)', 'Last synced 12 minutes ago'], ['Number', 'font-size:20px;font-weight:600;font-variant-numeric:tabular-nums', '£38,400'], ['Code', 'font-family:Space Mono,monospace;font-size:13px', 'sc_01K5T9']].map(([n, s, t]) => `<div><span>${n}</span><div style="${s}">${t}</div></div>`).join('')}</div></section>
    <section class="card"><header><div><h2>Key figures</h2><p>One joined strip on Overview. Lists use one line of text.</p></div></header>${kpis([['High risk', '23', '4 more than last month'], ['Fees at risk', '£38,400', 'a month']])}</section></div>`;

  const controls = `<div class="two"><section class="card"><header><div><h2>Buttons</h2><p>One main button on a screen. Red only for what cannot be undone.</p></div></header><div class="stackg">
    ${row('Kinds', b('Save changes', { kind: 'primary' }) + b('Cancel') + b('Learn more', { kind: 'plain' }) + b('Remove', { kind: 'danger' }))}
    ${row('With an icon', b('Add a source', { icon: 'plus' }) + b('', { icon: 'pencil', label: 'Rename' }) + b('', { icon: 'x', kind: 'plain', label: 'Dismiss' }))}
    ${row('Small', b('Approve', { sm: 1, kind: 'primary' }) + b('Edit', { sm: 1 }) + b('Skip', { sm: 1, kind: 'plain' }) + b('', { sm: 1, icon: 'copy', label: 'Copy' }))}
    ${row('Off or busy', b('Save', { kind: 'primary', disabled: 1 }) + b('Cancel', { disabled: 1 }) + b('Saving', { icon: 'busy', busy: 1, disabled: 1 }))}
    ${row('Open something', btn('Actions', 'menu', { icon: 'ellipsis', menu: 1 }) + btn('Dialog', 'dialog') + btn('Short message', 'toast'))}</div></section>
    <section class="card"><header><div><h2>Toggles and choices</h2><p>A toggle works at once. A checkbox waits for Save.</p></div></header><div class="stackg">
    ${row('Toggle', check('checkbox', 'Weekly digest', 1, 0, 'sw') + check('checkbox', 'Off', 0, 0, 'sw') + check('checkbox', 'Not available', 1, 1, 'sw'))}
    ${row('Checkbox', check('checkbox', 'Invoices', 1) + check('checkbox', 'Tickets') + check('checkbox', 'Always needed', 1, 1))}
    ${row('One of a few', check('radio', 'Every client', 1) + check('radio', 'Only mine'))}
    ${row('Switch view', `<div class="seg" role="group" aria-label="View" data-one><button type="button" aria-pressed="true">Chart</button><button type="button" aria-pressed="false">Table</button></div>`)}
    <div class="f"><div class="row apart"><label class="lab" for="sl">High risk starts at</label><strong class="num" id="slv">40%</strong></div><input type="range" id="sl" min="1" max="95" value="40"></div></div></section>
    <section class="card"><header><div><h2>Fields</h2><p>The label is always there. An error says what to do.</p></div></header><div class="fields">
    ${field('Name', inp('f1', '', { ph: 'Fernhill Water' }), { id: 'f1', hint: 'As your team knows it.' })}
    ${field('Domain', inp('f2', 'fernhill', { err: 'x' }), { id: 'f2', err: 'Enter a full one, such as fernhill.example.' })}
    ${field('Follow up on', dateBox('f3', E.iso(E.today() + 7)), { id: 'f3' })}
    ${field('Region', inp('f4', 'Set by your administrator', { disabled: 1 }), { id: 'f4' })}
    ${field('Six-digit code', `<div class="otp">${[...'204'].concat('', '', '').map((n, i) => `<input inputmode="numeric" maxlength="1" aria-label="Digit ${i + 1}" value="${n}">`).join('')}</div>`, { id: 'otp1' }).replace('<label class="lab" for="otp1">Six-digit code</label>', '<span class="lab">Six-digit code</span>')}
    ${field('Note', '<textarea id="f6" placeholder="What was agreed?"></textarea>', { id: 'f6' })}</div></section>
    <section class="card"><header><div><h2>Dropdowns</h2><p>Our own design everywhere. More than five options bring a search box.</p></div></header><div class="fields">
    ${field('Plan', sel('d1', 'Standard', ['Starter', 'Standard', 'Premium', 'Enterprise']), { id: 'd1', hint: 'Four options: a plain list.' })}
    ${field('Account manager', sel('d2', 'Marta Ellis', PEOPLE.slice(1)), { id: 'd2', hint: 'Seven options: with search.' })}
    ${field('Table', sel('d3', '', [['', 'Choose a table'], 'Invoices', 'Tickets'], { err: 'x' }), { id: 'd3', err: 'Choose a table.' })}
    ${field('Reason', combo('d4', '', () => ['Price', 'Service', 'Went to a competitor', 'Closed down'], { ph: 'Type or pick' }), { id: 'd4' })}</div>
    <div class="ddp still" style="margin-top:14px" aria-hidden="true"><div class="ddq">${ic('search')}<input type="text" value="ma" tabindex="-1" readonly style="background:var(--fb);cursor:default;color:inherit"></div><div class="ddl"><div role="option" class="at"><span class="grow"><mark>Ma</mark>rta Ellis</span>${ic('check').replace('class="ic', 'style="visibility:visible" class="ic')}</div><div role="option"><span class="grow">Em<mark>ma</mark> Boyd</span></div></div></div></section></div>`;

  const line = lines({ h: 190, left: 44, label: 'Fees kept over twelve months', x0: 1, x1: 12, yt: [80, 90, 100], y0: 80, xt: [1, 4, 8, 12], fy: v => v + '%', fx: v => 'Month ' + v, series: [{ name: 'With contact', color: 'var(--c1)', pts: Array.from({ length: 12 }, (_, i) => [i + 1, +(100 - i * .62).toFixed(1)]) }, { name: 'Without', color: 'var(--c2)', dash: 1, pts: Array.from({ length: 12 }, (_, i) => [i + 1, +(100 - i * 1.38).toFixed(1)]) }] });
  const why = `<div class="why">${[['Late payments', '4 in six months', 14.2], ['Support tickets', '11, up from 3', 9.6], ['Users signing in', '6 of 25', 7.1], ['Years as a client', '7 years', -5.4]].map(([n, s, v]) => `<div><span>${n}<small>${s}</small></span><span class="t"><i class="${v < 0 ? 'neg' : ''}" style="${v < 0 ? 'right' : 'left'}:50%;width:${Math.abs(v) / 14.2 * 49}%"></i></span><span class="v">${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(1)}</span></div>`).join('')}</div>`;
  const data = `<div class="two"><section class="card"><header><div><h2>Why this score</h2><p>SHAP values, wherever a rating appears. Red raises the risk and blue lowers it.</p></div></header>${why}</section>
    <section class="card"><header><div><h2>Fees kept</h2><p>Each line has a name and its own pattern.</p></div></header>${legend([['With contact', 'var(--c1)'], ['Without contact', 'var(--c2)']])}${line}</section>
    <section class="card flush"><header><div><h2>Table with tabs</h2></div></header><div class="tabs" role="tablist" data-one style="padding:0 8px"><button type="button" role="tab" aria-selected="true">Sources</button><button type="button" role="tab" aria-selected="false">Copies</button><button type="button" role="tab" aria-selected="false">Shapes</button></div>${table([['Source', r => `<span class="name">${r[0]}</span>`], ['Rows', r => F.n(r[1]), { num: 1 }], ['Status', r => badge(...r[2])]], [['Operations', 35000, ['Working', 'ok', 'circle-check']], ['Invoices.xlsx', 5210, ['Syncing', 'info', 'refresh']], ['Tickets', 18400, ['Changed shape', 'warn', 'triangle-alert']], ['Contracts', 0, ['Failed', 'bad', 'circle-alert']]], { cards: false })}</section>
    <section class="card"><header><div><h2>Code</h2><p>Always coloured, always with Copy.</p></div></header>${code(`{\n  "record": "client_4821",\n  "chance": 0.71,\n  "band": "high",\n  "model": 14,\n  "live": true\n}`)}</section></div>`;

  const DIALOG = `<header><h2>Put version 14 live?</h2><p>It replaces version 13 for every client.</p></header><div class="body">${'%'}</div>`;
  const says = `<div class="two"><div class="stackg"><section class="card"><header><div><h2>Status</h2><p>Filled tags for page titles, a dot and a word in tables. Colour never stands alone.</p></div></header><div class="row">${badge('Live', 'ok', 'circle-check')}${badge('Needs a check', 'warn', 'triangle-alert')}${badge('Failed', 'bad', 'circle-alert')}${badge('Syncing', 'info', 'refresh')}${badge('Draft')}</div></section>
    ${box('info', 'info', '<p><strong>Scores refresh every morning.</strong> The next run is at 06:00.</p>')}${box('warn', 'triangle-alert', '<p><strong>“postcode” has gone and “post_code” is new.</strong> It looks like a rename.</p>')}${box('bad', 'circle-alert', '<p><strong>The sign-in was refused.</strong> Ask for a new read-only password.</p>')}
    <section class="card"><header><div><h2>Working on it</h2></div></header><div class="stackg"><div class="row apart small"><span>Copying invoices</span><span class="num">64%</span></div><div class="meter"><i style="width:64%"></i></div><div class="skel" style="width:70%"></div><div class="skel" style="width:45%"></div></div></section></div>
    <div class="stackg"><div class="dlg">${DIALOG.replace('%', field('Why now', inp('why1', 'Better on small clients'), { id: 'why1' }))}<footer>${b('Cancel')}${b('Put live', { kind: 'primary' })}</footer></div>
    <div class="row top"><div class="mnu still" role="group" aria-label="Example menu"><h4>Actions</h4>${mi('Rename', 'demo', '', 'pencil')}${mi('Copy', 'demo', '', 'copy')}<hr>${mi('Remove', 'demo', '', 'trash')}</div><div class="toast">${ic('circle-check')}<span>Saved</span></div></div></div>
    <section class="card"><div class="empty">${ic('database')}<h3>No sources yet</h3><p>Add a table or connect a database to begin.</p><div class="row" style="justify-content:center">${b('Add a source', { kind: 'primary', icon: 'plus' })}</div></div></section>
    <label class="drop"><input type="file" class="sr" id="drop1">${ic('file-up')}<strong>Drop a file here, or choose one</strong><span class="muted small">CSV, Excel, JSON or Parquet, up to 5 GB</span></label></div>`;

  const quiet = `<div class="two"><section class="card"><header><div><h2>Filters</h2><p>One Filter button, then a chip for each filter in use.</p></div></header><div class="rim">${listing('p')}</div></section>
    <div class="stackg"><section class="card flush"><header><div><h2>Rows</h2><p>A dot and a word for a status. Actions appear on the row you are on, and always on touch screens.</p></div></header>${table([['Source', r => `<span class="name">${r[0]}</span>`], ['Status', r => badge(...r[1])], ['', acts]], [['Operations', ['Working', 'ok']], ['Tickets', ['Changed shape', 'warn']], ['Contracts', ['Failed', 'bad']]], { cards: false })}</section>
    <section class="card"><header><div><h2>Figures in one line</h2><p>For list pages, where the table matters more.</p></div></header>${strip([['23', 'at high risk'], ['£38,400', 'a month at risk'], ['61%', 'kept after contact']])}</section>
    <section class="card"><header><div><h2>View switch</h2><p>A raised tile in a grey groove. Black is left for the main button.</p></div></header><div class="seg" role="group" aria-label="Period" data-one><button type="button" aria-pressed="true">Month</button><button type="button" aria-pressed="false">Quarter</button><button type="button" aria-pressed="false">Year</button></div></section></div></div>`;

  const themed = s => `<div data-scope="${s}" class="scope" style="color-scheme:${s}"><div class="stackg"><div class="row apart"><strong>${s === 'dark' ? 'Dark' : 'Light'}</strong><span class="row">${b('Cancel', { sm: 1 })}${b('Save', { sm: 1, kind: 'primary' })}</span></div><section class="card flush">${clients(CLIENTS.slice(0, 4), { short: 1 })}</section><div class="row">${badge('Live', 'ok', 'circle-check')}${badge('Failed', 'bad', 'circle-alert')}${check('checkbox', 'Weekly digest', 1, 0, 'sw')}</div>${box('info', 'info', '<p>Scores refresh every morning.</p>')}</div></div>`;

  $('#main').innerHTML = `<section style="padding-top:20px"><h2 class="sr">In the product</h2>${app}<p class="hint">Made-up companies and people. Controls respond, but nothing is saved.</p></section>`
    + section('quiet', 'Lists stay quiet', 'Most of the product is lists, so nothing in a row asks for attention unless it needs some.', quiet)
    + section('looks', 'Colours, type and icons', 'The same few in every part of the product.', looks)
    + section('controls', 'Controls', 'Press them, type in them, or use the keyboard.', controls)
    + section('data', 'Data', 'Numbers line up, and every chart answers when you point at it.', data)
    + section('says', 'Messages and overlays', 'What ChurnGrid says, and what opens on top.', says)
    + section('themes', 'Light and dark', 'Both are chosen by hand. The page itself follows your device.', `<div class="two">${themed('light')}${themed('dark')}</div>`);

  const draw = () => {
    paintAll(); $$('input[type=range]').forEach(fill);
    const css = getComputedStyle(document.documentElement);
    $$('[data-colour]').forEach(e => { e.textContent = css.getPropertyValue('--' + e.dataset.colour).trim(); });
  };
  const opened = document.createElement('dialog'); opened.className = 'dlg'; opened.setAttribute('aria-label', 'Put version 14 live?'); document.body.append(opened);
  const ACT = {
    demo: () => toast('This one is only an example'), toast: () => toast('Saved'), copy: arg => copyText(arg),
    fopen: k => { U.fopen = U.fopen === k ? '' : k; for (const x of ['a', 'p']) relist(x, 1); $(`[data-do=fopen][data-arg=${k}]`)?.focus(); },
    unfilter: arg => { const [k, f] = arg.split(':'); set[k][f] = ''; relist(k, 1); $(`[data-do=fopen][data-arg=${k}]`)?.focus(); },
    clearfilter: k => { set[k].m = set[k].r = ''; relist(k, 1); $(`[data-do=fopen][data-arg=${k}]`)?.focus(); },
    menu: (_, el) => openMenu(el, '<h4>Actions</h4>' + mi('Rename', 'demo', '', 'pencil') + mi('Copy', 'demo', '', 'copy') + '<hr>' + mi('Remove', 'demo', '', 'trash')),
    dialog: () => { opened.innerHTML = DIALOG.replace('%', `<div class="fields">${field('Why now', inp('why2', ''), { id: 'why2' })}${field('Approved by', sel('by2', 'Marta Ellis', PEOPLE.slice(1)), { id: 'by2' })}</div>`) + `<footer>${btn('Cancel', 'close')}${btn('Put live', 'close', { kind: 'primary' })}</footer>`; opened.showModal(); },
    close: () => opened.close()
  };
  document.addEventListener('click', e => {
    const on = e.target.closest('[data-one] button');
    if (on) for (const x of on.parentNode.children) x.setAttribute(x.role === 'tab' ? 'aria-selected' : 'aria-pressed', x === on);
    const el = e.target.closest('[data-do]'), menu = $('body>.menu');
    if (menu && (!el || el !== menuFrom)) closeMenu();
    if (!el || el.disabled) return;
    if (el.tagName === 'A') e.preventDefault();
    if (menu && el === menuFrom) return closeMenu(true);
    if (el.dataset.do === 'fopen' && menu) closeMenu();
    ACT[el.dataset.do]?.(el.dataset.arg, el);
  });
  document.addEventListener('keydown', e => {
    const menu = $('body>.menu'); if (!menu) return;
    if (e.key === 'Escape') closeMenu(true);
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key], l = $$('button', menu);
    if (by) { e.preventDefault(); l[(l.indexOf(document.activeElement) + by + l.length) % l.length].focus(); }
  });
  document.addEventListener('input', e => { const s = e.target.id?.match(/^([ap])q$/); if (s) { set[s[1]].q = e.target.value; relist(s[1]); } if (e.target.id === 'sl') $('#slv').textContent = e.target.value + '%'; if (e.target.closest('.otp') && e.target.value) e.target.nextElementSibling?.focus(); });
  document.addEventListener('change', e => { const f = e.target.dataset?.ch === 'filter' && e.target.dataset.arg.split(':'); if (f) { const v = e.target.value; set[f[0]][f[1]] = ['Everyone', 'Any risk'].includes(v) ? '' : v; relist(f[0], 1); $(`#f-${f[1]}`)?.focus(); } if (e.target.id === 'drop1' && e.target.files[0]) toast(`${e.target.files[0].name} would be read here`); });
  const point = e => { const t = e.target.closest?.('[data-tip]'); if (t) { const r = t.getBoundingClientRect(), [a, c] = t.dataset.tip.split('|'); tip.show(`<b>${esc(a)}</b><br>${esc(c)}`, r.left, r.bottom - 10); } else if (!e.target.closest?.('.chart')) tip.hide(); };
  document.addEventListener('pointerover', point); document.addEventListener('focusin', point);
  addEventListener('scroll', () => { closeMenu(); tip.hide(); }, true);
  new MutationObserver(draw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  addEventListener('resize', draw); document.fonts?.ready.then(draw);
  draw();
}
