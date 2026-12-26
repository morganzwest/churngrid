/* Reads real files in the browser: CSV, TSV, JSON Lines and XLSX. Nothing is uploaded. */
'use strict';
(function (root) {
  const LIMIT = { bytes: 20e6, rows: 50000, cols: 200, cell: 4000, ratio: 200, unzipped: 150e6 };
  const fail = (title, text) => { const e = new Error(title); e.title = title; e.text = text; return e; };
  function delimited(text, name) {
    text = text.replace(/^\uFEFF/, ''); if (!text.trim()) throw fail('This file is empty', 'There are no rows to read. Export it again and check that it has a heading row.');
    const first = text.slice(0, text.indexOf('\n') < 0 ? undefined : text.indexOf('\n')), sep = ['\t', ';', '|', ','].map(s => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
    const out = []; let row = [], cur = '', q = false, quoteLine = 0, line = 1;
    for (let i = 0; i < text.length; i++) { const c = text[i]; if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else { if (c === '\n') line++; cur += c; } } else if (c === '"' && cur === '') { q = true; quoteLine = line; } else if (c === sep) { row.push(cur); cur = ''; } else if (c === '\n') { row.push(cur.replace(/\r$/, '')); cur = ''; out.push(row); row = []; line++; } else cur += c; }
    if (q) throw fail('A quotation mark is never closed', `It starts on line ${quoteLine}, so everything after it runs together. Fix that line and add the file again.`);
    if (cur !== '' || row.length) { row.push(cur.replace(/\r$/, '')); out.push(row); }
    return finish(out, name);
  }
  function finish(grid, name) {
    grid = grid.filter(r => r.some(v => v !== null && String(v).trim() !== '')); if (grid.length < 2) throw fail('No rows under the headings', 'ChurnGrid needs one heading row and at least one row of data.');
    let h = 0; while (h < Math.min(8, grid.length - 1) && grid[h].filter(v => v !== null && String(v).trim() !== '').length < Math.max(2, Math.min(grid[h + 1].length, grid[Math.min(h + 2, grid.length - 1)].length) * 0.6)) h++;
    const seen = {}, cols = grid[h].map((c, i) => { let n = String(c ?? '').trim().slice(0, 60) || 'column_' + (i + 1); if (seen[n]) n += '_' + (++seen[n]); else seen[n] = 1; return n; });
    if (cols.length > LIMIT.cols) throw fail(`This file has ${cols.length} columns`, `The limit is ${LIMIT.cols}. Remove the ones you do not need.`);
    const bad = [], rows = []; grid.slice(h + 1).forEach((r, i) => { if (r.length > cols.length + 1 && r.slice(cols.length).some(v => v)) { bad.push(h + i + 2); return; } rows.push(cols.map((_, j) => { let v = r[j]; if (v === undefined || v === '') return null; return typeof v === 'string' ? v.slice(0, LIMIT.cell) : v; })); });
    if (rows.length > LIMIT.rows) throw fail(`This file has ${rows.length.toLocaleString('en-GB')} rows`, `The prototype reads up to ${LIMIT.rows.toLocaleString('en-GB')}. The product reads large files in chunks.`);
    if (!rows.length) throw fail('No readable rows', 'Every row has more values than there are headings.');
    return { name, cols, rows, skipped: bad, headerRow: h + 1 };
  }
  async function unzip(buf) {
    const d = new DataView(buf), u = new Uint8Array(buf); let e = -1; for (let i = u.length - 22; i >= Math.max(0, u.length - 65557); i--) if (d.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw fail('This is not a readable XLSX file', 'It may be damaged, password protected or an older .xls file. Save it again as .xlsx.');
    const n = d.getUint16(e + 10, true), files = {}; let o = d.getUint32(e + 16, true), total = 0;
    for (let i = 0; i < n && i < 2000; i++) { const m = d.getUint16(o + 10, true), cs = d.getUint32(o + 20, true), us = d.getUint32(o + 24, true), nl = d.getUint16(o + 28, true), xl = d.getUint16(o + 30, true), cl = d.getUint16(o + 32, true), lo = d.getUint32(o + 42, true), name = new TextDecoder().decode(u.subarray(o + 46, o + 46 + nl)); total += us; if (total > LIMIT.unzipped || (cs && us / cs > LIMIT.ratio && us > 5e6)) throw fail('This file unpacks to an unsafe size', 'Its contents are far larger than the file itself, a common sign of a harmful file. It was not opened.'); files[name] = { m, cs, lo }; o += 46 + nl + xl + cl; }
    return { names: Object.keys(files), async text(name) { const f = files[name]; if (!f) return null; const s = f.lo + 30 + d.getUint16(f.lo + 26, true) + d.getUint16(f.lo + 28, true), raw = u.subarray(s, s + f.cs); if (f.m === 0) return new TextDecoder().decode(raw); return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text(); } };
  }
  async function xlsx(buf, file) {
    const z = await unzip(buf); if (z.names.some(n => /vbaProject/i.test(n))) throw fail('This workbook contains macros', 'ChurnGrid never opens files that can run code. Save it as a plain .xlsx and add it again.');
    const xml = s => { if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw fail('This workbook has unsafe content', 'It declares outside entities, which ordinary spreadsheets never do. It was not opened.'); return new DOMParser().parseFromString(s, 'text/xml'); }, tag = (n, t) => [...n.getElementsByTagNameNS('*', t)];
    const wb = await z.text('xl/workbook.xml'); if (!wb) throw fail('This is not an XLSX workbook', 'The file is a zip, but it has no workbook inside.');
    const rel = {}; tag(xml(await z.text('xl/_rels/workbook.xml.rels') || '<a/>'), 'Relationship').forEach(r => rel[r.getAttribute('Id')] = r.getAttribute('Target'));
    const ss = await z.text('xl/sharedStrings.xml'), strings = ss ? tag(xml(ss), 'si').map(si => tag(si, 't').map(t => t.textContent).join('')) : [];
    const st = await z.text('xl/styles.xml'), dateStyle = []; if (st) { const x = xml(st), fm = {}; tag(x, 'numFmt').forEach(f => fm[f.getAttribute('numFmtId')] = f.getAttribute('formatCode')); const xfs = tag(x, 'cellXfs')[0]; if (xfs) tag(xfs, 'xf').forEach((f, i) => { const id = +f.getAttribute('numFmtId'); dateStyle[i] = (id >= 14 && id <= 22) || /[dmy]{1,4}[^a-z]+[dmy]/i.test(fm[id] || ''); }); }
    const out = [], skipped = [];
    for (const s of tag(xml(wb), 'sheet')) {
      const name = s.getAttribute('name'), t = rel[s.getAttribute('r:id')] || '', path = t.startsWith('/') ? t.slice(1) : 'xl/' + t, body = await z.text(path); if (!body) continue; const grid = [];
      for (const r of tag(xml(body), 'row')) { const row = []; for (const c of tag(r, 'c')) { const ref = (c.getAttribute('r') || '').replace(/\d/g, ''); let j = 0; for (const ch of ref) j = j * 26 + ch.charCodeAt(0) - 64; j = ref ? j - 1 : row.length; const ty = c.getAttribute('t'), v = tag(c, 'v')[0]; let val = null; if (ty === 's' && v) val = strings[+v.textContent] ?? null; else if (ty === 'inlineStr') val = tag(c, 't').map(x => x.textContent).join(''); else if (v) { if (ty === 'str') val = v.textContent; else if (ty === 'b') val = v.textContent === '1' ? 'Yes' : 'No'; else if (ty === 'e') val = null; else { const num = +v.textContent; val = dateStyle[+c.getAttribute('s')] ? E.iso(Math.round(num) - 25569) : num; } } while (row.length < j) row.push(null); row[j] = val; } grid.push(row); }
      try { out.push(finish(grid, name)); } catch (e) { skipped.push(name); }
    }
    if (!out.length) throw fail('No tables found in this workbook', 'Each sheet needs a heading row with data underneath.'); out.skippedSheets = skipped; return out;
  }
  async function read(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase(), base = file.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/\W+/g, '_').replace(/^_|_$/g, '') || 'table';
    if (file.size > LIMIT.bytes) throw fail('This file is too large for the prototype', `It is ${(file.size / 1e6).toFixed(0)} MB and the limit here is 20 MB. The product takes files up to 5 GB and reads them in chunks.`);
    if (!file.size) throw fail('This file is empty', 'There is nothing in it to read.');
    if (['xlsm', 'xlsb', 'xls'].includes(ext)) throw fail(`.${ext} files are not accepted`, ext === 'xlsm' ? 'They can contain macros, which are programs. Save the workbook as a plain .xlsx.' : 'Save the workbook as .xlsx and add it again.');
    if (ext === 'parquet') throw fail('The prototype cannot read Parquet', 'The product can. Here, use CSV, TSV, JSON Lines or XLSX, or the sample files.');
    if (ext === 'xlsx') return xlsx(await file.arrayBuffer(), file);
    if (['csv', 'tsv', 'txt'].includes(ext)) { const t = await file.text(); if (t.includes('\u0000')) throw fail('This is not a text file', 'It contains data that a CSV never has. Check that you picked the right file.'); return [delimited(t, base)]; }
    if (['jsonl', 'ndjson', 'json'].includes(ext)) { const t = (await file.text()).trim(); let recs; try { recs = t.startsWith('[') ? JSON.parse(t) : t.split(/\r?\n/).filter(Boolean).map((l, i) => { try { return JSON.parse(l); } catch { throw fail(`Line ${i + 1} is not valid JSON`, 'Each line must be one complete record.'); } }); } catch (e) { throw e.title ? e : fail('This is not valid JSON', 'Use one record per line, or a list of records.'); } if (!recs.length || typeof recs[0] !== 'object') throw fail('No records found', 'Each line must be one record with named values.'); const cols = [...new Set(recs.slice(0, 500).flatMap(r => Object.keys(r || {})))]; return [finish([cols, ...recs.map(r => cols.map(c => { const v = r ? r[c] : null; return v !== null && typeof v === 'object' ? JSON.stringify(v) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v ?? null; }))], base)]; }
    throw fail(`.${ext} files are not supported`, 'Use CSV, TSV, JSON Lines, Parquet or XLSX.');
  }
  root.FILES = { read, delimited, LIMIT };
})(window);
