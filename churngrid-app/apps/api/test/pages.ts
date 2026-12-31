/**
 * Plain pages for somebody trying ChurnGrid: the emails it would have sent, a customer's database, and what stands in for
 * the page where another service asks about an app.
 */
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

/** The six digits an authenticator app would show, for somebody who looks around without one. */
export function codesPage(people: readonly { name: string; email: string; code: string }[], left: number) {
  return page(
    'Six-digit codes',
    `<p>What an authenticator app would show, for the made-up people here. Each code works once, and the next one is here in ${left} seconds. This page is only part of trying ChurnGrid: the product has nothing like it.</p>${
      people
        .map(
          (p) =>
            `<section><h2>${safe(p.name)}</h2><small>${safe(p.email)}</small><p style="font:600 28px ui-monospace,monospace;letter-spacing:.15em;margin:6px 0 0">${p.code}</p></section>`,
        )
        .join('') || '<p><b>Nobody has set up a second step yet.</b></p>'
    }`,
  );
}

export function mailPage(box: readonly Mail[], to: string | null) {
  const shown = box.filter((m) => !to || m.to === to).toReversed();
  const links = (text: string) =>
    safe(text).replaceAll(/https?:\/\/[^\s<]+/g, (link) => `<a href="${link}">${link}</a>`);
  return page(
    'Emails',
    `<p>Nothing is really sent. Reload this page to see a new one. <a href="/codes">Six-digit codes</a></p>${
      shown
        .map(
          (m) =>
            `<section><h2>${safe(m.subject)}</h2><small>To ${safe(m.to)}</small><pre>${links(m.text)}</pre></section>`,
        )
        .join('') || '<p><b>No emails yet.</b></p>'
    }`,
  );
}

/** `asked` is what ChurnGrid sends somebody to HubSpot with. */
export function approvalPage(asked: URLSearchParams) {
  const scopes = asked.get('scope')?.split(' ') ?? [];
  const kept = [...asked].map(([name, value]) => `<input type="hidden" name="${safe(name)}" value="${safe(value)}">`);
  return page(
    'A stand-in for HubSpot',
    `<p>This is not HubSpot. The real one would ask you to sign in and choose an account here. The account is made up, and
nothing leaves this computer.</p>
<section><h2>ChurnGrid asks for access to an account</h2><p>${scopes.map((s) => `<code>${safe(s)}</code>`).join(', ')}</p>
<form>${kept.join('')}<label>Account number<input name="account" value="20260041" inputmode="numeric" pattern="[1-9][0-9]{0,11}" required></label>
<button>Approve</button></form>
<p><a href="${safe(`${asked.get('redirect_uri')}?error=access_denied&state=${asked.get('state')}`)}">Do not approve</a></p></section>`,
  );
}

/** Stands in for the page on which somebody approves an app in their accounting system, or at Google. */
export function booksPage(name: string, asked: URLSearchParams) {
  const [what, of] = asked.has('trigger_onepick')
    ? ['sheet', 'read one sheet']
    : ['company', 'read the books of a company'];
  const kept = [...asked].map(([key, value]) => `<input type="hidden" name="${safe(key)}" value="${safe(value)}">`);
  return page(
    `A stand-in for ${name}`,
    `<p>This is not ${name}. The real one would ask you to sign in and choose a ${what} here. The ${what} is made up, and
nothing leaves this computer.</p>
<section><h2>ChurnGrid asks to ${of}</h2><p><code>${safe(asked.get('scope') ?? '')}</code></p>
<form>${kept.join('')}<label>${what === 'sheet' ? 'Sheet' : 'Company'}<input name="company" value="Harbour ${what === 'sheet' ? 'client list' : 'IT Support'} (made up)" required></label>
<button>Approve</button></form>
<p><a href="${safe(`${asked.get('redirect_uri')}?error=access_denied&state=${asked.get('state')}`)}">Do not approve</a></p></section>`,
  );
}

/** A step of a workflow, as HubSpot would run it. `told` is what ChurnGrid answered. */
export function workflowPage(form: { account: string; record: string }, told?: object) {
  return page(
    'A stand-in for a HubSpot workflow',
    `<p>This is not HubSpot. It sends ChurnGrid a made-up company, signed as HubSpot would sign it.</p>
<section><h2>Send record for evaluation</h2><form method="post"><label>Account number<input name="account" value="${safe(form.account)}" required></label>
<label>Client ID<input name="record" value="${safe(form.record)}" required></label><button>Send</button></form></section>
${told ? `<section><h2>What ChurnGrid answered</h2><pre>${safe(JSON.stringify(told, null, 2))}</pre></section>` : ''}`,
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
${button('Let a week pass', 'week')}${button(now.renamed ? 'Give the column its name back' : 'Rename a column, monthly_fee', 'rename')}</section>
<section><h2>A month in ChurnGrid</h2><p>A monthly report needs a month that is over. Once everyone has been scored twice, this dates the first scores to the end of last month.</p>
${button('Date the first scores back', 'month')}</section>`,
  );
}
