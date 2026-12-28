/* The component page: every control and every state in one place. It is also the reference for the real design system. */
'use strict';
const KIT = { plan: 'Standard', who: 'Marta Ellis', none: '', band: 40, on: true };
const kitv = k => (U.kit = U.kit || { ...KIT })[k];
A.kitset = (k, el) => { kitv(k); U.kit[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value; render(); };
A.kitbusy = async () => { U.kit = { ...U.kit, busy: true }; render(); await sleep(1600); U.kit.busy = false; render(); toast('Saved'); };
A.kitdemo = () => toast('This button is only an example');
A.kitdialog = () => openDialog('kit');
A.kitmenu = (_, el) => openMenu(el, '<h4>Actions</h4>' + mi('Rename', 'kitdemo', '', 'pencil') + mi('Copy', 'kitdemo', '', 'copy') + '<hr>' + mi('Remove', 'kitdemo', '', 'trash'));
D.kit = () => ({ title: 'An example dialog', desc: 'Lists open above the dialog and Escape closes the list first.', body: `<div class="fields">${field('Account manager', sel('kd1', 'Marta Ellis', KITP, {}), { id: 'kd1' })}${field('Due', dateBox('kd2', E.iso(E.today() + 7)), { id: 'kd2' })}</div>`, foot: btn('Cancel', 'close') + btn('Done', 'close', { kind: 'primary' }) });
const KITP = ['Marta Ellis', 'Tom Ashdown', 'Priya Nair', 'Owen Carter', 'Lena Fischer', 'Sam Doyle', 'Zoë Hart', 'Ravi Menon'];
const kitYear = () => ({ kinds: [['score'], ['tickets', 'Tickets'], ['action', 'Actions']], hist: [[270, 0.08], [180, 0.12], [90, 0.19], [0, 0.31]].map(([d, p]) => ({ asOf: E.today() - d, p, v: 1 })), next: [], ev: [[261, 'tickets', 'Ticket, priority low'], [87, 'tickets', 'Ticket, priority high', true], [81, 'action', 'Call the client']].map(([d, kind, title, bad]) => ({ d: E.today() - d, kind, title, sub: '', bad })) });
const kitRow = (name, html) => `<div class="kit"><h3>${name}</h3><div class="row">${html}</div></div>`;
V.components = () => head('Components', 'Every control ChurnGrid uses, in every state. The real product is built from the same set.', btn('Open in a dialog', 'kitdialog'))
  + card('Buttons', 'One primary button per screen or dialog. Red is only for something that removes or cannot be undone.', `<div class="stack">
    ${kitRow('Kinds', btn('Save changes', 'kitdemo', { kind: 'primary' }) + btn('Cancel', 'kitdemo') + btn('Learn more', 'kitdemo', { kind: 'plain' }) + btn('Remove', 'kitdemo', { kind: 'danger' }))}
    ${kitRow('With an icon', btn('Add a source', 'kitdemo', { icon: 'plus' }) + btn('Download', 'kitdemo', { icon: 'download', kind: 'primary' }) + btn('', 'kitdemo', { icon: 'pencil', label: 'Rename' }) + btn('', 'kitdemo', { icon: 'x', kind: 'plain', label: 'Dismiss' }))}
    ${kitRow('Small, for tables', btn('Approve', 'kitdemo', { sm: 1, kind: 'primary' }) + btn('Edit', 'kitdemo', { sm: 1 }) + btn('Skip', 'kitdemo', { sm: 1, kind: 'plain' }) + btn('', 'kitdemo', { sm: 1, icon: 'copy', label: 'Copy' }))}
    ${kitRow('Not available', btn('Save changes', 'kitdemo', { kind: 'primary', disabled: 1 }) + btn('Cancel', 'kitdemo', { disabled: 1 }) + btn('Remove', 'kitdemo', { kind: 'danger', disabled: 1 }))}
    ${kitRow('Working', btn(kitv('busy') ? 'Saving' : 'Try saving', 'kitbusy', { kind: 'primary', icon: kitv('busy') ? 'busy' : 'save', busy: kitv('busy'), disabled: kitv('busy') }))}
    ${kitRow('Menu', btn('Actions', 'kitmenu', { icon: 'ellipsis', menu: 1 }))}</div>`)
  + card('Dropdowns', 'Up to five options open as a plain list. More than five get a search box. Arrow keys, Home, End, Enter and Escape all work.', `<div class="fields">
    ${field('Plan', sel('k1', kitv('plan'), ['Starter', 'Standard', 'Premium', 'Enterprise'], { ch: 'kitset', arg: 'plan' }), { id: 'k1', hint: 'Four options, so no search.' })}
    ${field('Account manager', sel('k2', kitv('who'), KITP, { ch: 'kitset', arg: 'who' }), { id: 'k2', hint: 'Eight options, so it can be searched. Accents are ignored.' })}
    ${field('Nothing chosen', sel('k3', kitv('none'), [['', 'Choose a region'], 'North', 'South', 'Midlands'], { ch: 'kitset', arg: 'none' }), { id: 'k3' })}
    ${field('With an error', sel('k4', '', [['', 'Choose a table'], 'Invoices', 'Tickets'], { err: 'Choose a table.' }), { id: 'k4', err: 'Choose a table.' })}
    ${field('Not available', sel('k5', 'Daily', ['Daily', 'Weekly'], { disabled: 1 }), { id: 'k5' })}
    ${field('Type or pick', combo('k6', '', recList, { ph: 'Start typing' }), { id: 'k6', hint: 'Suggests as you type and accepts anything.' })}</div>`)
  + card('Text, search and dates', 'The label is always visible. An error says what to do next.', `<div class="fields">
    ${field('Text', inp('k7', '', { ph: 'Fernhill Water' }), { id: 'k7' })}
    ${field('With an error', inp('k8', 'fernhill', { err: 'x' }), { id: 'k8', err: 'Enter a full domain, such as fernhill.example.' })}
    ${field('Not available', inp('k9', 'Set by your administrator', { disabled: 1 }), { id: 'k9' })}
    ${field('Date', dateBox('k10', E.iso(E.today())), { id: 'k10', hint: 'Type it or pick it.' })}
    ${field('Search', searchBox('k11', ''), { id: 'k11' })}
    ${field('Note', '<textarea id="k12" placeholder="What was agreed?"></textarea>', { id: 'k12' })}</div>`)
  + card('Toggles, checkboxes, choices and sliders', 'A toggle takes effect at once. A checkbox waits for the form to be saved.', `<div class="stack">
    ${kitRow('Toggle', `<label class="check"><input type="checkbox" role="switch" class="sw" data-ch="kitset" data-arg="on"${kitv('on') ? ' checked' : ''}><span>Weekly digest</span></label><label class="check"><input type="checkbox" role="switch" class="sw" disabled><span>Not available, off</span></label><label class="check"><input type="checkbox" role="switch" class="sw" checked disabled><span>Not available, on</span></label>`)}
    ${kitRow('Checkbox', `<label class="check"><input type="checkbox" checked><span>Invoices</span></label><label class="check"><input type="checkbox"><span>Tickets</span></label><label class="check"><input type="checkbox" checked disabled><span>Clients, always needed</span></label>`)}
    ${kitRow('One of a few', `<label class="check"><input type="radio" name="kr" checked><span>Every client</span></label><label class="check"><input type="radio" name="kr"><span>Only mine</span></label><label class="check"><input type="radio" name="kr" disabled><span>Not available</span></label>`)}
    ${kitRow('Switch view', seg('kit', [['a', 'Chart'], ['b', 'Table']], U.tab.kit || 'a'))}
    <div class="f" style="max-width:420px"><div class="row apart"><label class="lab" for="k13">High risk starts at</label><strong class="num">${kitv('band')}%</strong></div><input type="range" id="k13" min="1" max="95" value="${kitv('band')}" data-in="kitset" data-arg="band"></div></div>`)
  + card('Charts', 'Point at a chart for its values.', `<div class="stack">
    <div class="kit"><h3>Largest first</h3>${hbars([['Months since last order', 6.2], ['Tickets in the last 90 days', 4.8], ['Late invoices', 1.4]].map(([label, v]) => ({ label, v, t: v.toFixed(1) })))}</div>
    <div class="kit"><h3>Two groups</h3><div>${legend([['Contacted', 'var(--c1)'], ['Similar, not contacted', 'var(--ref)']])}<div class="pair">${[['All actions', '86 contacts', 8, 17], ['Call the client', '49 contacts', 10, 16]].map(([n, s, a, b]) => `<div><span><strong>${n}</strong><small>${s}</small></span><span class="pb"><i style="width:${a * 4}%"></i><em>${a}%</em></span><span class="pb s"><i style="width:${b * 4}%"></i><em>${b}%</em></span></div>`).join('')}</div></div></div>
    <div class="kit"><h3>What happened when</h3>${laneChart(kitYear(), E.today() - 365, E.today(), { name: 'an example', gone: null })}</div></div>`)
  + card('Badges and messages', 'Colour always comes with words or an icon.', `<div class="stack"><div class="row">${badge('Live', 'ok', 'circle-check')}${badge('Needs a check', 'warn', 'triangle-alert')}${badge('Failed', 'bad', 'circle-alert')}${badge('Draft')}</div>${box('info', 'info', '<p><strong>Scores refresh every morning.</strong> The next run is at 06:00.</p>')}${box('warn', 'triangle-alert', '<p><strong>Two columns changed.</strong> Check the data map before the next run.</p>')}${box('bad', 'circle-alert', '<p><strong>The sign-in was refused.</strong> Ask for a new read-only password.</p>')}</div>`);
