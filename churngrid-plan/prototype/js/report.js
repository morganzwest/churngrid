/* A small PDF writer for the monthly report. Text stays as real text, so it can be searched, copied and read aloud.
   It uses the fonts every PDF reader already has, so nothing is embedded or fetched. */
'use strict';
const PDF = (() => {
  const W = { r: '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584', b: '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584' };
  for (const k in W) W[k] = W[k].split(' ').map(Number);
  const SPECIAL = { '€': 128, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151, '…': 133, '−': 150 }, WIDE = { 128: 556, 145: 222, 146: 222, 147: 333, 148: 333, 149: 350, 150: 556, 151: 1000, 133: 1000 };
  // one byte for each character; anything these fonts cannot draw becomes a question mark rather than a broken file
  const bytes = s => [...String(s).normalize('NFC')].map(c => { const n = c.codePointAt(0); return SPECIAL[c] || (n >= 32 && n < 127) || (n >= 160 && n < 256) ? SPECIAL[c] || n : 63; });
  const width = (s, size, bold) => bytes(s).reduce((t, n) => t + (n < 127 ? W[bold ? 'b' : 'r'][n - 32] : WIDE[n] || 556), 0) / 1000 * size;
  const n2 = v => (Math.round(v * 100) / 100).toString(), rgb = h => [1, 3, 5].map(i => n2(parseInt(h.slice(i, i + 2), 16) / 255)).join(' ');
  function doc(meta) {
    const pages = []; let ops; const PW = 595.28, PH = 841.89, Y = y => n2(PH - y);
    const d = {
      w: PW, h: PH, page() { ops = []; pages.push(ops); return d; }, pages, width,
      text(s, x, y, o = {}) { const size = o.size || 10, b = bytes(s), tw = o.align ? width(s, size, o.bold) : 0; ops.push(`BT /${o.bold ? 'B' : 'R'} ${size} Tf ${rgb(o.color || '#16181d')} rg ${n2(o.align === 'right' ? x - tw : o.align === 'center' ? x - tw / 2 : x)} ${Y(y)} Td <${b.map(n => n.toString(16).padStart(2, '0')).join('')}> Tj ET`); return d; },
      wrap(s, x, y, w, o = {}) { const size = o.size || 10, lead = o.lead || size * 1.42; let line = ''; for (const word of String(s).split(/\s+/)) { const t = line ? line + ' ' + word : word; if (width(t, size, o.bold) > w && line) { d.text(line, x, y, o); y += lead; line = word; } else line = t; } if (line) { d.text(line, x, y, o); y += lead; } return y; },
      fit(s, w, size, bold) { s = String(s); if (width(s, size, bold) <= w) return s; while (s.length > 1 && width(s + '…', size, bold) > w) s = s.slice(0, -1); return s.trimEnd() + '…'; },
      rect(x, y, w, h, c) { ops.push(`${rgb(c)} rg ${n2(x)} ${Y(y + h)} ${n2(w)} ${n2(h)} re f`); return d; },
      line(x1, y1, x2, y2, c = '#cdd1d8', w = 0.75, dash) { ops.push(`${rgb(c)} RG ${w} w ${dash ? '[4 3]' : '[]'} 0 d ${n2(x1)} ${Y(y1)} m ${n2(x2)} ${Y(y2)} l S`); return d; },
      path(pts, c, o = {}) { const p = pts.map(([x, y], i) => `${n2(x)} ${Y(y)} ${i ? 'l' : 'm'}`).join(' '); ops.push(o.fill ? `${rgb(c)} rg ${p} h f` : `${rgb(c)} RG ${o.w || 1.5} w [] 0 d 1 j ${p} S`); return d; },
      bytes() {
        const obj = [], out = [], str = s => `<FEFF${[...s].flatMap(c => { const n = c.codePointAt(0); return n > 65535 ? [0xD800 + ((n - 65536) >> 10), 0xDC00 + ((n - 65536) & 1023)] : [n]; }).map(n => n.toString(16).padStart(4, '0')).join('')}>`, k = pages.length;
        obj[1] = `<< /Type /Catalog /Pages 2 0 R /Lang (en-GB) /ViewerPreferences << /DisplayDocTitle true >> >>`; obj[2] = `<< /Type /Pages /Count ${k} /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] >>`;
        obj[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'; obj[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'; obj[5] = `<< /Title ${str(meta.title)} /Producer ${str('ChurnGrid prototype')} /CreationDate (D:${meta.date}) >>`;
        pages.forEach((p, i) => { const s = p.join('\n'); obj[6 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /R 3 0 R /B 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`; obj[7 + i * 2] = `<< /Length ${s.length} >>\nstream\n${s}\nendstream`; });
        let pos = 0; const put = s => { out.push(s); pos += s.length; }, at = []; put('%PDF-1.7\n'); for (let i = 1; i < obj.length; i++) { at[i] = pos; put(`${i} 0 obj\n${obj[i]}\nendobj\n`); } const x = pos; put(`xref\n0 ${obj.length}\n0000000000 65535 f \n` + at.slice(1).map(a => String(a).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${obj.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${x}\n%%EOF\n`);
        return Uint8Array.from(out.join(''), c => c.charCodeAt(0));
      }
    }; return d;
  }
  return { doc, width };
})();

/* The report itself. It draws only what was frozen when the report was made, so the same report always gives the same file. */
function reportPdf(r) {
  const x = r.data, say = reportWords(x), d = PDF.doc({ title: `${x.workspace}: ${x.month} report`, date: new Date(r.at).toISOString().slice(0, 19).replace(/\D/g, '') + 'Z' }), L = 48, R = d.w - 48, IN = '#16181d', MU = '#545a68', C1 = '#0079a3', BAD = '#a3123f', full = R - L; let y;
  const gbp = F.gbp, H2 = (t, sub) => { d.text(t, L, y, { size: 13, bold: 1 }); y += 15; if (sub) y = d.wrap(sub, L, y, full, { size: 9, color: MU }) + 2; y += 4; };
  const tbl = (cols, rows) => { const hd = () => { cols.forEach(c => d.text(c.t, c.r ? L + c.x + c.w : L + c.x, y, { size: 8.5, color: MU, align: c.r ? 'right' : '' })); y += 5; d.line(L, y, R, y); y += 12; }; hd(); for (const row of rows) { if (y > 770) { d.page(); y = 60; hd(); } cols.forEach((c, i) => d.text(d.fit(row[i], c.w, 9.5, i === 0), c.r ? L + c.x + c.w : L + c.x, y, { size: 9.5, bold: i === 0, align: c.r ? 'right' : '' })); y += 5; d.line(L, y, R, y, '#e8eaed', 0.5); y += 11.5; } y += 12; };
  d.page(); y = 58; d.text(x.workspace, L, y, { size: 10.5, color: MU }); y += 24; d.text(x.title, L, y, { size: 21, bold: 1 }); y += 17; d.text(`${x.question}  Made on ${longDay(dayOf(r.at))}.${r.erased ? ` Changed on ${longDay(dayOf(r.erased))}, because a record in it was erased.` : ''}`, L, y, { size: 9.5, color: MU }); y += 24;
  for (const s of say.summary) { d.rect(L, y - 6.5, 3, 3, C1); y = d.wrap(s, L + 12, y, full - 12, { size: 11, lead: 15.5 }) + 3; } y += 10;
  const boxes = all => { const kw = (full - 8 * (all.length - 1)) / all.length; all.forEach(([a, b, c], i) => { const kx = L + i * (kw + 8); d.rect(kx, y, kw, 62, '#f1f2f4'); d.text(a, kx + 9, y + 15, { size: 8.5, color: MU }); d.text(b, kx + 9, y + 36, { size: 16, bold: 1 }); d.text(d.fit(c, kw - 16, 8), kx + 9, y + 51, { size: 8, color: MU }); }); y += 90; }; boxes(say.kpis);
  if (x.forecast) { const f = x.forecast, M = f.months; H2(say.forecast.title, `${say.forecast.about} ${say.forecast.range}${f.big ? '' : ' The scale does not start at zero, so a change looks larger than it is.'}`); if (f.big) boxes(say.forecast.either); else { const T = y, Hh = 140, X0 = L + 44, min = Math.min(...M.map(m => m.lo)), max = Math.max(...M.map(m => m.hi)), step = [500, 1000, 2500, 5000, 10000, 20000, 25000, 50000, 100000, 250000, 500000].find(s => (max - min * 0.97) / s <= 5) || 1e6, lo = Math.floor(min * 0.97 / step) * step, hi = Math.ceil(max / step) * step, X = i => X0 + i / (M.length - 1) * (R - X0 - 10), Y = v => T + Hh - (v - lo) / (hi - lo) * Hh; for (let v = lo; v <= hi + 1; v += step) { d.line(X0, Y(v), R, Y(v), '#dfe2e7', 0.5); d.text(F.k(v), X0 - 6, Y(v) + 3, { size: 8, color: MU, align: 'right' }); } d.path([...M.map((m, i) => [X(i), Y(m.hi)]), ...M.map((m, i) => [X(i), Y(m.lo)]).reverse()], '#cbe4ed', { fill: 1 }); d.path(M.map((m, i) => [X(i), Y(m.exp)]), C1, { w: 2 }); M.forEach((m, i) => d.text(i ? `${i * 30} days` : F.day(f.asOf).replace(/ \d+$/, ''), X(i), T + Hh + 14, { size: 8, color: MU, align: i === M.length - 1 ? 'right' : 'center' })); const e = last(M); d.text(gbp(e.exp), X(M.length - 1), Y(e.exp) - 7, { size: 9, bold: 1, align: 'right' }); y = T + Hh + 38; } }
  H2('How the month went'); tbl([{ t: 'What', x: 0, w: 230 }, { t: 'Start', x: 240, w: 80, r: 1 }, { t: 'End', x: 330, w: 80, r: 1 }, { t: 'Change', x: 420, w: 79, r: 1 }], say.month);
  d.page(); y = 58;
  /* without the columns of money where nobody knows any */ const listed = (cols, rows) => { const keep = cols.map((c, i) => i).filter(i => x.paid || !cols[i].money); tbl(keep.map(i => cols[i]), rows.map(row => keep.map(i => row[i]))); };
  H2(say.top.title, say.top.about); listed([{ t: cap(x.noun), x: 0, w: 185 }, { t: 'Account manager', x: 192, w: 105 }, { t: 'Pays a month', x: 300, w: 62, r: 1, money: 1 }, { t: 'Chance', x: 368, w: 50, r: 1 }, { t: 'Value at risk', x: 424, w: 75, r: 1, money: 1 }], x.top.map(t => [x.names ? t.name : t.id, t.owner || 'No account manager', gbp(t.money), F.pct(t.p), gbp(t.risk)]));
  H2(`${cap(x.nouns)} that ${x.past}`, say.left); if (x.left.length) listed([{ t: cap(x.noun), x: 0, w: 185 }, { t: 'Day', x: 192, w: 100 }, { t: 'Paid a month', x: 300, w: 62, r: 1, money: 1 }, { t: 'Chance given', x: 368, w: 60, r: 1 }, { t: 'Risk', x: 434, w: 65, r: 1 }], x.left.map(t => [x.names ? t.name : t.id, longDay(t.gone), gbp(t.money), t.p === null ? 'Not scored' : F.pct(t.p), t.band || 'Not scored']));
  if (y > 600) { d.page(); y = 58; }
  for (const [t, s] of say.notes) { d.text(t, L, y, { size: 13, bold: 1 }); y = d.wrap(s, L, y + 17, full, { size: 10 }) + 12; if (y > 740) { d.page(); y = 58; } }
  d.pages.forEach((p, i) => { const add = (s, ax, o) => { const keep = d.pages[i]; const t = PDF.doc({ title: '', date: '' }).page(); t.text(s, ax, 812, o); keep.push(...t.pages[0]); }; add(`${r.id}  ·  Made-up data from the ChurnGrid prototype  ·  Fingerprint ${r.hash.slice(0, 16)}`, L, { size: 8, color: MU }); add(`Page ${i + 1} of ${d.pages.length}`, R, { size: 8, color: MU, align: 'right' }); });
  return d.bytes();
}
/* Inside a Claude artifact a page has to ask before it can save a file. Anywhere else a normal download link works. */
let saver;
async function saveFile(name, data, type) {
  const blob = new Blob([data], { type }); if (saver === undefined && window.claude && typeof window.claude.use === 'function') { try { saver = await window.claude.use('downloads'); } catch { saver = null; } }
  if (saver) { await saver.save({ filename: name, data: blob }); return; }
  const a = document.createElement('a'), u = URL.createObjectURL(blob); a.href = u; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 20000);
}
