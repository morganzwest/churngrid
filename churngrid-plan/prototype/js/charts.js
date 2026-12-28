/* Charts drawn at their real width as SVG, each with a hover value and a table view. */
'use strict';
const CH = { reg: new Map(), n: 0 };
const chart = (draw, label) => { const k = 'c' + (++CH.n); CH.reg.set(k, draw); return `<div class="chart" role="img" aria-label="${esc(label)}" data-chart="${k}"></div>`; };
const chartRO = new ResizeObserver(es => es.forEach(e => { const el = e.target; if (el._w !== el.clientWidth) paint(el); }));
function paint(el) { const f = CH.reg.get(el.dataset.chart); if (!f || !el.clientWidth) return; el._w = el.clientWidth; el._f = el.dataset.chart; f(el, el.clientWidth); }
function paintAll() { $$('[data-chart]').forEach(el => { if (el._f !== el.dataset.chart) { chartRO.observe(el); paint(el); } }); const live = new Set($$('[data-chart]').map(e => e.dataset.chart)); for (const k of CH.reg.keys()) if (!live.has(k)) CH.reg.delete(k); }
const asTable = (cols, rows) => `<details class="more"><summary>Show as a table</summary><div class="scroll"><table class="dense"><thead><tr>${cols.map((c, i) => `<th class="${i ? 'num' : ''}">${c}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((v, i) => `<td class="${i ? 'num' : ''}">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
const nice = max => { const p = 10 ** Math.floor(Math.log10(max || 1)); const s = [1, 2, 2.5, 5, 10].map(k => k * p).find(s => max / s <= 4) || p; return Array.from({ length: Math.ceil(max / s - 1e-9) + 1 }, (_, i) => i * s); };

/* line chart. series: [{name, color, dash, pts:[[x,y]]}], x numeric. band: {pts:[[x,low,high]]} shades a range. y0 starts the scale above zero */
function lines(o) {
  return chart((el, W) => {
    const H = o.h || 220, L = o.left || 46, R = 14, T = 12, B = 40, xs = o.series.flatMap(s => s.pts.map(p => p[0])), x0 = o.x0 ?? Math.min(...xs), x1 = o.x1 ?? Math.max(...xs), ty = o.yt || nice(o.ymax || Math.max(...o.series.flatMap(s => s.pts.map(p => p[1]))) || 1), ym = ty[ty.length - 1], X = v => L + (x1 === x0 ? 0.5 : (v - x0) / (x1 - x0)) * (W - L - R), yb = o.y0 || 0, Y = v => H - B - (v - yb) / (ym - yb) * (H - T - B);
    const xt = o.xt || [], step = Math.ceil(xt.length / Math.max(2, Math.floor((W - L) / 74)));
    let s = `<svg viewBox="0 0 ${W} ${H}" height="${H}">` + ty.map(t => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(--grid)"/><text x="${L - 8}" y="${Y(t) + 4}" text-anchor="end">${o.fy(t)}</text>`).join('') + xt.filter((_, i) => (xt.length - 1 - i) % step === 0).map(t => `<text x="${X(t)}" y="${H - B + 17}" text-anchor="${X(t) > W - 40 ? 'end' : X(t) < L + 20 ? 'start' : 'middle'}">${o.fx(t)}</text>`).join('') + (o.xl ? `<text x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle">${o.xl}</text>` : '');
    if (o.ref) s += `<line x1="${L}" x2="${W - R}" y1="${Y(o.ref[0])}" y2="${Y(o.ref[0])}" stroke="var(--ref)" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${L + 6}" y="${Y(o.ref[0]) - 6}">${o.ref[1]}</text>`;
    if (o.band) s += `<path d="${[...o.band.pts.map(p => [p[0], p[2]]), ...[...o.band.pts].reverse().map(p => [p[0], p[1]])].map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('')}Z" fill="${o.band.color}" fill-opacity=".22"/>`;
    for (const q of o.series) s += `<path d="${q.pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('')}" fill="none" stroke="${q.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${q.dash ? ' stroke-dasharray="6 4"' : ''}/>` + (q.dots ? q.pts.map(p => `<circle cx="${X(p[0])}" cy="${Y(p[1])}" r="4" fill="${q.color}" stroke="var(--card)" stroke-width="2"/>`).join('') : '');
    el.innerHTML = s + `<g class="cross" visibility="hidden"><line y1="${T}" y2="${H - B}" stroke="var(--ref)"/></g><rect x="${L}" y="0" width="${W - L - R}" height="${H - B}" fill="transparent"/></svg>`;
    const g = $('.cross', el), hit = $('rect', el);
    hit.onpointermove = e => { const r = hit.getBoundingClientRect(), v = x0 + (e.clientX - r.left) / r.width * (x1 - x0), near = q => q.pts.reduce((a, b) => Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a), px = near(o.series[0])[0]; g.setAttribute('visibility', 'visible'); g.firstChild.setAttribute('x1', X(px)); g.firstChild.setAttribute('x2', X(px)); tip.show(`<b>${o.fx(px)}</b><br>` + o.series.filter(q => !q.quiet).map(q => `${esc(q.name)}: ${(o.fv || o.fy)(near(q)[1])}`).join('<br>'), e.clientX, e.clientY); };
    hit.onpointerleave = () => { g.setAttribute('visibility', 'hidden'); tip.hide(); };
  }, o.label);
}
const legend = items => `<div class="legend">${items.map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join('')}</div>`;
/* columns. data: [{x, y, t}] */
function columns(o) {
  return chart((el, W) => {
    const H = o.h || 200, L = o.left || 46, R = 6, T = 12, B = 40, n = o.data.length, ty = nice(Math.max(...o.data.map(d => d.y)) || 1), ym = ty[ty.length - 1], bw = (W - L - R) / n, w = Math.min(24, bw - 3), Y = v => H - B - v / ym * (H - T - B), step = Math.ceil(n / Math.max(2, Math.floor((W - L) / 58)));
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}">` + ty.map(t => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(--grid)"/><text x="${L - 8}" y="${Y(t) + 4}" text-anchor="end">${o.fy(t)}</text>`).join('') + o.data.map((d, i) => { const x = L + bw * i + (bw - w) / 2, y = Y(d.y), h = H - B - y, r = Math.min(4, h); return `<path data-i="${i}" d="M${x} ${H - B}V${y + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${H - B}z" fill="${d.c || 'var(--c1)'}"/><rect data-i="${i}" x="${L + bw * i}" y="${T}" width="${bw}" height="${H - T - B}" fill="transparent"/>${i % step === 0 ? `<text x="${x + w / 2}" y="${H - B + 17}" text-anchor="middle">${d.x}</text>` : ''}`; }).join('') + (o.xl ? `<text x="${(L + W) / 2}" y="${H - 4}" text-anchor="middle">${o.xl}</text>` : '') + '</svg>';
    $$('rect', el).forEach(r => { r.onpointermove = e => tip.show(o.data[r.dataset.i].t, e.clientX, e.clientY); r.onpointerleave = tip.hide; });
  }, o.label);
}
const hbars = (items, max) => `<div class="hbars">${items.map(i => `<div><span>${esc(i.label)}</span><span class="b"><i style="width:${Math.max(1, i.v / (max || Math.max(...items.map(x => x.v))) * 100)}%${i.c ? ';background:' + i.c : ''}"></i></span><span class="v">${i.t}</span></div>`).join('')}</div>`;
/* reasons: what pushed this score up or down from the average */
function reasons(ex, feats, n = 5) {
  const parts = ex.parts.slice(0, n), rest = ex.parts.slice(n).reduce((s, p) => s + p.pts, 0), m = Math.max(...ex.parts.map(p => Math.abs(p.pts)), 0.01), line = (name, sub, v) => `<div><span>${esc(name)}<small>${esc(sub)}</small></span><span class="t"><i class="${v < 0 ? 'neg' : ''}" style="${v < 0 ? 'right' : 'left'}:50%;width:${Math.abs(v) / m * 49}%"></i></span><span class="v">${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}</span></div>`;
  return `<div class="why">${parts.map(p => { const f = feats.find(f => f.key === p.key) || { label: p.key, kind: 'num' }; return line(f.label, F.fact(f, p.value), p.pts); }).join('')}${ex.parts.length > n ? line('Everything else', plural(ex.parts.length - n, 'smaller reason'), rest) : ''}</div><p class="hint">Points add up from a starting point of ${F.pct1(ex.base)}, for a ${esc(noun())} with nothing unusual, to this score of ${F.pct1(ex.p)}. <span class="nowrap">Red raises the risk,</span> blue lowers it.</p>`;
}
