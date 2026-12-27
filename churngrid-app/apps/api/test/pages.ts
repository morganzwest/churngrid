/** Two plain pages for somebody trying ChurnGrid: the emails it would have sent, and a customer's database. */
import type { Mail } from '@churngrid/auth';

const safe = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const page = (title: string, body: string) => `<!doctype html><html lang="en-GB"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>${title}</title><style>
:root{color-scheme:light dark}body{font:15px/1.5 system-ui;max-width:760px;margin:32px auto;padding:0 16px}
h1{font-size:22px}h2{font-size:16px;margin:0 0 6px}section{border:1px solid #8885;border-radius:4px;padding:14px;margin:12px 0}
pre{white-space:pre-wrap;font:inherit;margin:0}small{opacity:.7}label{display:grid;grid-template-columns:110px 1fr auto;gap:8px;margin:6px 0;align-items:center}
input,textarea{font:13px ui-monospace,monospace;padding:6px;width:100%;box-sizing:border-box}textarea{height:110px}button{padding:6px 12px;font:inherit}form{display:inline}
</style><h1>${title}</h1>${body}
<script>for(const b of document.querySelectorAll('[data-copy]'))b.onclick=async()=>{await navigator.clipboard.writeText(b.previousElementSibling.value);b.textContent='Copied'}</script></html>`;

export function mailPage(box: readonly Mail[], to: string | null) {
  const shown = box.filter((m) => !to || m.to === to).toReversed();
  const links = (text: string) =>
    safe(text).replaceAll(/https?:\/\/[^\s<]+/g, (link) => `<a href="${link}">${link}</a>`);
  return page(
    'Emails',
    `<p>Nothing is really sent. Reload this page to see a new one.</p>${
      shown
        .map(
          (m) =>
            `<section><h2>${safe(m.subject)}</h2><small>To ${safe(m.to)}</small><pre>${links(m.text)}</pre></section>`,
        )
        .join('') || '<p><b>No emails yet.</b></p>'
    }`,
  );
}

export function customerPage(
  who: { host: string; port: number; database: string; user: string; password: string; certificate: string },
  now: { on: Date; renamed: boolean; said: string },
) {
  const field = (name: string, value: string) =>
    `<label>${name}${value.includes('\n') ? `<textarea readonly>${safe(value)}</textarea>` : `<input readonly value="${safe(value)}">`}<button type="button" data-copy>Copy</button></label>`;
  const button = (name: string, does: string) =>
    `<form method="post"><button name="do" value="${does}">${name}</button></form> `;
  const day = now.on.toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
  return page(
    'The database of Harbour IT Support',
    `<p>A made-up firm, with made-up clients. Copy these into “Add a source”, PostgreSQL.</p>
${now.said ? `<p><b>${safe(now.said)}</b></p>` : ''}
<section>${field('Host', who.host)}${field('Port', String(who.port))}${field('Database', who.database)}${field('User', who.user)}${field('Password', who.password)}${field('Certificate', who.certificate)}</section>
<section><h2>It is ${day} there</h2><p>Change something, then press “Sync now” in ChurnGrid.</p>
${button('Let a week pass', 'week')}${button(now.renamed ? 'Give the column its name back' : 'Rename a column, monthly_fee', 'rename')}</section>`,
  );
}
