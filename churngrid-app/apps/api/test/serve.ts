/**
 * The API and the worker on a throwaway database, for the console's browser tests and for `pnpm try`. The last argument
 * is `sample` when somebody wants to look around, and then the customer's database holds a whole made-up firm.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import { Actions } from '@churngrid/actions';
import { Auth, type Mail } from '@churngrid/auth';
import { codeAt, stepAt } from '@churngrid/auth/totp';
import { connect } from '@churngrid/db';
import { Digests, sendDigests } from '@churngrid/digest';
import { Inside, Outside } from '@churngrid/egress';
import { Enrich } from '@churngrid/enrich';
import { Health } from '@churngrid/health';
import { Evaluations, HubSpot } from '@churngrid/hubspot';
import { Keys } from '@churngrid/keys';
import { Maps, Records } from '@churngrid/maps';
import { GoingLive, History, Models } from '@churngrid/models';
import { Notifications, sendDue as sendNotifications, tell } from '@churngrid/notifications';
import { clearDue, Privacy, privacyWork } from '@churngrid/privacy';
import { Worker } from '@churngrid/queue';
import { askOutside, queueUpdate, Recipes } from '@churngrid/recipes';
import { Reports, reportWork } from '@churngrid/reports';
import { afterLive, Batches, Comparing, isErased, Lists, lastScore, Scores, SingleScores } from '@churngrid/scores';
import { Questions } from '@churngrid/settings';
import { Approvals, Connections, Copies, Roles, Sources, syncDue, Uploads } from '@churngrid/sources';
import { bucketAnswers, connectStorage, prepareBuckets, Store } from '@churngrid/storage';
import {
  ACTOR,
  fillTheirs,
  type MadeUpBooks,
  type MadeUpSheet,
  madeUpBooks,
  madeUpSheet,
  QUICK,
  ROLES,
  startBucket,
  startCompaniesHouse,
  startDatabase,
  startEngine,
  startGoogle,
  startGuard,
  startHubSpot,
  startJev,
  startLinks,
  startObjects,
  startPostgres,
  startQuickBooks,
  startReader,
  startReceiver,
  startSage,
  startXero,
  THEIR_HOST,
} from '@churngrid/testing';
import { sampleDatabase } from '@churngrid/testing/sample-database';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { LocalKey, Vault } from '@churngrid/vault';
import { allWork, Watching } from '@churngrid/watching';
import { sendDue, Webhooks } from '@churngrid/webhooks';
import { serve } from '@hono/node-server';
import { makeApi } from '../src/app.ts';
import { Installation } from '../src/installation.ts';
import { posting } from '../src/post.ts';
import { approvalPage, booksPage, codesPage, customerPage, mailPage, workflowPage } from './pages.ts';

const [address = '', port = '', mailPort = '', sample = ''] = process.argv.slice(2);
const keys = makeTokenKeys();
const bucket = await startBucket(async (id) => {
  const found = await t.asAdmin((sql) => sql`select 1 from churngrid.organisations where id = ${id}`);
  return found.length > 0;
});
/** Another system of the customer's, for webhooks to call. The guard here knows no other either. */
const HOOKS = 'hooks.harbour.example';
const there = await startHubSpot();
there.fill(240);
const [t, objects, reader, engine, guard, theirs, receiver, house, jev, xero, quickbooks, sage, google, links] =
  await Promise.all([
    startDatabase(),
    startObjects(),
    startReader(keys.publicKey, [bucket.certificate, there.ca].join('\n')),
    startEngine(keys.publicKey),
    startGuard(keys.publicKey),
    startPostgres(),
    startReceiver(HOOKS),
    startCompaniesHouse(),
    startJev(),
    startXero(),
    startQuickBooks(),
    startSage(),
    startGoogle(),
    startLinks(),
  ]);
/** Accounting systems, with the name that each has over there. */
const accounts = {
  xero: { name: 'Xero', there: xero },
  quickbooks: { name: 'QuickBooks Online', there: quickbooks },
  sage: { name: 'Sage Accounting', there: sage },
};
guard.names[HOOKS] = guard.names[THEIR_HOST] ?? [];
guard.open(receiver.port, 8443);
/** Stand-ins for Companies House, HubSpot, accounting systems and Google, where everything is made up, and for Jev. */
guard.serve(house);
guard.serve(there);
guard.serve(jev);
for (const { there } of Object.values(accounts)) for (const service of there.services) guard.serve(service);
for (const service of [...google.services, links]) guard.serve(service);
/** Files that anybody can read who has the link. The first leads on to another address, as a shared file often does. */
const clients = [
  'Client ID,Client,Signed on,Monthly fee',
  'C-1,Fernhill,14/03/2024,90',
  'C-2,Oakfield,02/11/2024,300',
  '',
];
links.files.set('/clients.csv', { status: 302, headers: { location: '/shared/clients.csv' } });
links.files.set('/shared/clients.csv', { status: 200, body: Buffer.from(clients.join('\n')) });
links.files.set('/semicolons.csv', {
  status: 200,
  body: Buffer.from(['Exported by hand;;;', ...clients].join('\n').replaceAll(',', ';')),
});
links.files.set('/sign-in', { status: 200, body: Buffer.from('<!doctype html><title>Sign in</title>') });
receiver.answer = async ({ path }) => {
  if (!path.startsWith('/broken')) return 200;
  await new Promise((done) => setTimeout(done, 1500));
  return 500;
};
const firm = sample ? await sampleDatabase(theirs) : undefined;
if (!firm) await fillTheirs(theirs);
/** A made-up customer's database, to connect to. The guard here knows no other address. */
const { database, user, password, certificate } = theirs;
const customer = {
  ...{ host: THEIR_HOST, port: guard.open(theirs.port), database, user, password, certificate },
  // And a bucket of theirs at Amazon, with the role that may read it
  files: { bucket: bucket.bucket, folder: 'exports', region: 'eu-west-2', role: ROLES.good },
};
guard.open(bucket.port, 443);
await bucket.put('exports/clients.csv', 'id,name,plan,seats\nC-1,Fernhill,Basic,4\nC-2,Oakfield,Premium,12\n');
for (const [month, rows] of Object.entries({
  '2026-01': ['1,C-1,90', '2,C-2,300'],
  '2026-02': ['3,C-1,90', '4,C-2,340'],
}))
  await bucket.put(`exports/invoices/${month}.csv`, ['number,client,amount', ...rows, ''].join('\n'));
const vault = new Vault(new LocalKey(randomBytes(32)));
const auth = new Auth({
  db: t.db,
  vault,
  address,
  outside: {
    // Stands in for the DNS, where every record is in place but those of a domain that begins with “waiting”
    texts: async (_, name) =>
      (
        await t.asAdmin(
          (sql) => sql`select record from churngrid.domains
          where '_churngrid.' || name = ${name} and name not like 'waiting%'`,
        )
      ).map((row) => row.record),
    send: async () => Promise.reject(new Error('There are no providers here')),
  },
  // Stands in for the list of stolen passwords, which is on the internet. Somebody looking around tries real ones
  breached: async (p) => (sample ? /stolen|password|qwerty|12345/i : /stolen/).test(p),
  evenMs: 100,
  passwordCost: QUICK,
});
const s3 = connectStorage(objects.connection);
await prepareBuckets(s3, objects.buckets);
const store = new Store({ s3, bucket: objects.buckets.files, vault, db: t.db });
const tokens = new TokenMaker(keys.privateKey);
const toHubSpot = {
  db: t.db,
  vault,
  address,
  app: there.app,
  approval: `http://localhost:${mailPort}/hubspot`,
  outside: new Outside({ guard: guard.address, tokens: tokens, ca: there.ca, wait: 3000 }),
};
const hubspot = new HubSpot(toHubSpot);
const outside = new Outside({
  guard: guard.address,
  tokens,
  ca: [house.ca, jev.ca, xero.ca, quickbooks.ca, sage.ca, google.ca, links.ca].join('\n'),
});
const approvals = new Approvals({
  ...{ db: t.db, vault, outside, address },
  apps: { xero: xero.app, quickbooks: quickbooks.app, sage: sage.app, sheets: google.app },
  page: `http://localhost:${mailPort}/books`,
});
const parts = {
  db: t.db,
  store,
  vault,
  guard: guard.address,
  reader: new Inside(reader.address),
  engine: new Inside(engine.address),
  tokens,
  hubspot,
  // A made-up identity, and a made-up service that lends the role above
  roles: new Roles({
    arn: 'arn:aws:iam::111111111111:user/churngrid',
    credentials: { accessKeyId: 'made-up', secretAccessKey: 'made-up' },
    outside: { send: bucket.lend },
  }),
  outside,
  approvals,
};
const hooks = {
  db: t.db,
  vault,
  outside: new Outside({ guard: guard.address, tokens: parts.tokens, ca: receiver.ca, wait: 3000 }),
};
const evaluations = new Evaluations(
  toHubSpot,
  hubspot,
  (tenant, asked) => lastScore(t.db, tenant, asked),
  (tx, tenant, asked) => isErased(tx, vault, tenant, asked),
);
const box: Mail[] = [];
/** Addresses that the mail server does not take. */
const refused = new Set<string>();
const send = posting(auth, async (mail) => {
  if (refused.has(mail.to))
    throw Object.assign(new Error('No such mailbox'), { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 });
  box.push(mail);
});
const letters = { db: t.db, address, people: (tenant: Parameters<typeof auth.everyone>[0]) => auth.everyone(tenant) };
const say = (entry: object) => process.stderr.write(`${JSON.stringify(entry)}\n`);
new Worker({
  db: t.db,
  handlers: {
    ...allWork({ ...parts, address }),
    ...reportWork(parts),
    ...privacyWork({ ...parts, keeper: connect(t.urls.privacy) }),
  },
  schedules: {
    'sync-sources': { everySeconds: 60, run: (signal) => syncDue(parts, signal) },
    'send-notifications': {
      everySeconds: 5,
      run: (signal) =>
        sendNotifications(
          {
            db: t.db,
            address,
            reach: (tenant, user) => auth.reach(tenant, user),
            send,
          },
          signal,
        ),
    },
    'send-digests': {
      everySeconds: 2,
      run: (signal) => sendDigests({ ...letters, send }, signal),
    },
    'clear-old': { everySeconds: 900, run: () => clearDue(parts) },
    'check-approvals': { everySeconds: 1, run: (signal) => approvals.checkDue(signal) },
    'send-webhooks': { everySeconds: 1, run: (signal) => sendDue({ ...hooks, log: say }, signal) },
    'renew-hubspot': { everySeconds: 1, run: (signal) => hubspot.renewDue(say, signal) },
    'answer-hubspot': { everySeconds: 1, run: (signal) => evaluations.finishDue(say, signal) },
  },
  pollMs: 100,
  againMs: 500,
  atOnce: 8,
  log: say,
}).start();
const copies = new Copies(store);
const services = {
  auth,
  approvals,
  keys: new Keys(t.db),
  connections: new Connections(parts, ['203.0.113.10', '203.0.113.11']),
  uploads: new Uploads(parts),
  sources: new Sources(parts, copies),
  maps: new Maps(parts, copies, queueUpdate),
  questions: new Questions(parts),
  recipes: new Recipes(parts),
  enrich: new Enrich(parts),
  webhooks: new Webhooks(hooks),
  hubspot,
  evaluations,
  models: new Models(parts),
  goingLive: new GoingLive(parts, afterLive),
  history: new History(parts.db),
  comparing: new Comparing(parts),
  scores: new Scores(parts, copies),
  lists: new Lists(parts),
  records: new Records(parts, askOutside),
  health: new Health(parts, copies),
  digests: new Digests({ ...letters, mail: true }),
  notifications: new Notifications(parts),
  batches: new Batches(parts, copies),
  single: new SingleScores(parts, copies),
  actions: new Actions(parts),
  watching: new Watching(parts),
  installation: new Installation({
    db: t.db,
    release: 'v1.4.0',
    mail: true,
    ask: {
      storage: () => bucketAnswers(s3, objects.buckets.files),
      engine: () => new Inside(engine.address).answers(),
      reader: () => new Inside(reader.address).answers(),
      guard: () => new Inside(guard.address).answers(),
    },
  }),
  privacy: new Privacy(parts),
  reports: new Reports({ ...parts, people: letters.people }),
};
const api = makeApi({ ...services, address, log: say });
serve({
  fetch: api.fetch,
  port: Number(port),
  hostname: '127.0.0.1',
  // As in `api.ts`. After five seconds, which is usual, the console may just be about to use the connection again
  serverOptions: { keepAliveTimeout: 130_000 },
});

/** As if everybody had first been scored at the end of last month, wherever they were scored again since. */
const monthAgo = (workspace = '') =>
  t.asAdmin(
    (
      sql,
    ) => sql`update churngrid.runs set day = to_char(date_trunc('month', now() at time zone 'Europe/London') - interval '1 day', 'YYYY-MM-DD')
      where id in (select distinct on (goal_id) id from churngrid.runs one
        where ${workspace} in ('', workspace_id)
          and exists (select from churngrid.runs later where later.goal_id = one.goal_id and later.at > one.at)
        order by goal_id, at)`,
  );
/** The made-up companies in the books, by their names. */
const companies = new Map<string, MadeUpBooks>();
/** And the made-up sheets, each in the Google account of somebody else. */
const lists = new Map<string, { person: string; sheet: MadeUpSheet }>();
createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');
  const reads = request.headers.accept?.includes('text/html');
  const show = (page: string) => response.setHeader('content-type', 'text/html; charset=utf-8').end(page);
  if (pathname === '/refuse-mail' && request.headers['x-churngrid-test']) {
    refused.add(searchParams.get('to') ?? '');
    return void response.end();
  }
  if (pathname === '/time-for-mail' && request.headers['x-churngrid-test']) {
    // As if the two minutes were over that a notification waits for others
    await t.asAdmin(
      (sql) => sql`update churngrid.notifications set mail_at = now() where mail_at is not null and user_id =
        (select id from churngrid.users where email = ${searchParams.get('to')})`,
    );
    return void response.end();
  }
  if (pathname === '/stop-webhook' && request.headers['x-churngrid-test']) {
    // As after a day in which every call failed
    const path = searchParams.get('path') ?? '';
    const all = await t.asAdmin((sql) => sql`select distinct org_id, workspace_id from churngrid.webhooks`);
    for (const { org_id: orgId, workspace_id: workspaceId } of all)
      for (const { id, url } of (await services.webhooks.list({ orgId, workspaceId, actor: ACTOR })).hooks)
        if (url.endsWith(path)) {
          await t.asAdmin(
            (sql) =>
              sql`update churngrid.webhooks set failures = 10, paused_at = now(), paused_by = 'failures' where id = ${id}`,
          );
          const tenant = { orgId, workspaceId, actor: ACTOR };
          await t.db.withTenant(tenant, (tx) => tell(tx, tenant, { kind: 'hook.paused', ref: id }));
        }
    return void response.end();
  }
  if (pathname === '/month-ago' && request.headers['x-churngrid-test']) {
    await monthAgo(searchParams.get('workspace') ?? '');
    return void response.end();
  }
  if (pathname === '/hubspot/workflow') {
    let sent = '';
    for await (const chunk of request) sent += chunk;
    const form = new URLSearchParams(sent);
    const [account, record] = [form.get('account') ?? '20260041', form.get('record') ?? ''];
    if (request.method !== 'POST') return void show(workflowPage({ account, record }));
    const ask = async (what: string, body: object) => {
      const text = JSON.stringify({ origin: { portalId: Number(account) }, ...body });
      // Signed for the address that people know, whichever way it gets here
      const headers = there.signed(`${address}/api/hubspot/${what}`, text);
      const answer = await api.request(`/api/hubspot/${what}`, { method: 'POST', headers, body: text });
      return (await answer.json()) as { options?: { value: string }[] };
    };
    const objectId = randomInt(1_000_000, 900_000_000);
    there.put('0-2', objectId, { client_id: record, name: 'A made-up company' });
    const { options } = await ask('questions', { objectTypeId: '0-2' });
    const callbackId = `ap-${account}-${objectId}`;
    there.waiting.set(callbackId, undefined);
    const told = await ask('evaluate', {
      callbackId,
      object: { objectId, objectType: 'COMPANY' },
      inputFields: { question: options?.[0]?.value ?? '' },
    });
    return void show(workflowPage({ account, record }, told));
  }
  if (pathname === '/hubspot') {
    // Stands in for the page at HubSpot where somebody approves an app
    const account = Number(searchParams.get('account'));
    if (request.headers['x-churngrid-test']) {
      // An administrator of the account removes the app, and the next renewal is due
      there.remove(account);
      await t.asAdmin(
        (sql) => sql`update churngrid.hubspot_connections set renew_at = now() where portal_id = ${account}`,
      );
      return void response.end();
    }
    if (!account || !searchParams.has('client_id')) return void show(approvalPage(searchParams));
    searchParams.delete('account');
    return void response.writeHead(302, { location: there.approve(`${address}/?${searchParams}`, account) }).end();
  }
  if (pathname === '/customer') {
    // Something for a test to change over there, such as a new column
    let change = '';
    for await (const chunk of request) change += chunk;
    // No page on the web can send this header
    if (firm && reads) {
      let said = '';
      // Only its own buttons can do this, and no other page on the web
      if (request.headers['sec-fetch-site'] === 'same-origin' && change === 'do=week')
        said = (await firm.week()) ? 'A week has passed.' : 'The sample ends here.';
      if (request.headers['sec-fetch-site'] === 'same-origin' && change === 'do=rename') {
        await firm.rename();
        said = 'The column has another name now.';
      }
      if (request.headers['sec-fetch-site'] === 'same-origin' && change === 'do=month') {
        await monthAgo();
        said = 'Your first scores are from the end of last month now.';
      }
      return void show(customerPage(customer, { on: firm.today(), renamed: await firm.renamed(), said }));
    }
    if (change && request.headers['x-churngrid-test']) await theirs.run((sql) => sql.unsafe(change));
    return void response.end(JSON.stringify(customer));
  }
  // What somebody would copy from its site for developers
  if (pathname === '/companies-house') return void response.end(JSON.stringify({ key: house.key, asked: house.asked }));
  const [, kind = ''] = /^\/books\/(\w+)$/.exec(pathname) ?? [];
  if (kind === 'xero' || kind === 'quickbooks' || kind === 'sage') {
    const { name, there } = accounts[kind];
    const company = searchParams.get('company') ?? '';
    if (request.headers['x-churngrid-test']) {
      // Somebody takes ChurnGrid out of that company, and the daily look is due
      there.withdraw(company);
      await t.asAdmin((sql) => sql`update churngrid.connections set check_at = now() where database = ${company}`);
      return void response.end();
    }
    if (!company) return void show(booksPage(name, searchParams));
    const books = companies.get(company) ?? madeUpBooks(30, 18, company);
    companies.set(company, books);
    there.books = [books];
    const { code, company: number }: { code: string; company?: string } = there.approve();
    const back = new URLSearchParams({ code, state: searchParams.get('state') ?? '' });
    // QuickBooks says here which company it was
    if (number) back.set('realmId', number);
    return void response.writeHead(302, { location: `${address}/books/connected?${back}` }).end();
  }
  if (pathname === '/books/sheets') {
    const name = searchParams.get('company') ?? '';
    if (request.headers['x-churngrid-test']) {
      google.withdraw(lists.get(name)?.person);
      await t.asAdmin((sql) => sql`update churngrid.connections set check_at = now() where database = ${name}`);
      return void response.end();
    }
    if (!name) return void show(booksPage('Google', searchParams));
    const list = lists.get(name) ?? { person: String(randomInt(10 ** 12, 10 ** 13)), sheet: madeUpSheet(40, name) };
    lists.set(name, list);
    Object.assign(google, { person: list.person, chosen: [list.sheet] });
    const { code, company = '' } = google.approve();
    const back = new URLSearchParams({ code, state: searchParams.get('state') ?? '', picked_file_ids: company });
    return void response.writeHead(302, { location: `${address}/books/connected?${back}` }).end();
  }
  if (sample && pathname === '/codes') {
    const all = await t.asAdmin(
      (sql) => sql`select name, email, org_id, sealed_id from churngrid.authenticators a
        join churngrid.users u on u.id = a.user_id where a.state = 'active' order by a.created_at`,
    );
    const people = [];
    for (const { name, email, org_id: orgId, sealed_id: sealedId } of all) {
      const tenant = { orgId, actor: ACTOR };
      const key = await t.db.withTenant(tenant, (tx) => vault.open(tx, tenant, 'authenticator.key', sealedId));
      people.push({ name, email, code: codeAt(key, stepAt(new Date())) });
    }
    const left = 30 - (Math.floor(Date.now() / 1000) % 30);
    // Loads itself again when the digits change
    response.setHeader('refresh', String(left));
    return void show(codesPage(people, left));
  }
  if (pathname === '/jev') return void response.end(JSON.stringify({ key: jev.key, asked: jev.asked }));
  const to = searchParams.get('to');
  await auth.sendWaiting(send);
  if (reads) return void show(mailPage(box, to));
  response.end(JSON.stringify(box.filter((m) => m.to === to)));
}).listen(Number(mailPort), '127.0.0.1');
