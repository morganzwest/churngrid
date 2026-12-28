/**
 * The API and the worker on a throwaway database, for the console's browser tests and for `pnpm try`. The last argument
 * is `sample` when somebody wants to look around, and then the customer's database holds a whole made-up firm.
 */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { Auth, type Mail } from '@churngrid/auth';
import { Inside } from '@churngrid/egress';
import { Keys } from '@churngrid/keys';
import { copied, Maps, matching } from '@churngrid/maps';
import { Worker } from '@churngrid/queue';
import { Connections, Copies, handlers, Sources, syncDue, Uploads } from '@churngrid/sources';
import { connectStorage, prepareBuckets, Store } from '@churngrid/storage';
import {
  fillTheirs,
  QUICK,
  startDatabase,
  startGuard,
  startObjects,
  startPostgres,
  startReader,
  THEIR_HOST,
} from '@churngrid/testing';
import { sampleDatabase } from '@churngrid/testing/sample-database';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { LocalKey, Vault } from '@churngrid/vault';
import { serve } from '@hono/node-server';
import { makeApi } from '../src/app.ts';
import { customerPage, mailPage } from './pages.ts';

const [address = '', port = '', mailPort = '', sample = ''] = process.argv.slice(2);
const keys = makeTokenKeys();
const [t, objects, reader, guard, theirs] = await Promise.all([
  startDatabase(),
  startObjects(),
  startReader(keys.publicKey),
  startGuard(keys.publicKey),
  startPostgres(),
]);
const firm = sample ? await sampleDatabase(theirs) : undefined;
if (!firm) await fillTheirs(theirs);
/** A made-up customer's database, to connect to. The guard here knows no other address. */
const { database, user, password, certificate } = theirs;
const customer = { host: THEIR_HOST, port: guard.open(theirs.port), database, user, password, certificate };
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
const parts = {
  db: t.db,
  store,
  vault,
  guard: guard.address,
  reader: new Inside(reader.address),
  tokens: new TokenMaker(keys.privateKey),
};
const say = (entry: object) => process.stderr.write(`${JSON.stringify(entry)}\n`);
new Worker({
  db: t.db,
  handlers: { ...handlers(parts, copied), ...matching(parts) },
  schedules: { 'sync-sources': { everySeconds: 60, run: (signal) => syncDue(parts, signal) } },
  pollMs: 100,
  againMs: 500,
  atOnce: 8,
  log: say,
}).start();
const copies = new Copies(store);
const services = {
  auth,
  keys: new Keys(t.db),
  connections: new Connections(parts, ['203.0.113.10', '203.0.113.11']),
  uploads: new Uploads(parts),
  sources: new Sources(parts, copies),
  maps: new Maps(parts, copies),
};
serve({
  fetch: makeApi({ ...services, address, log: say }).fetch,
  port: Number(port),
  hostname: '127.0.0.1',
  // As in `api.ts`. After five seconds, which is usual, the console may just be about to use the connection again
  serverOptions: { keepAliveTimeout: 130_000 },
});

const box: Mail[] = [];
createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');
  const reads = request.headers.accept?.includes('text/html');
  const show = (page: string) => response.setHeader('content-type', 'text/html; charset=utf-8').end(page);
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
      return void show(customerPage(customer, { on: firm.today(), renamed: await firm.renamed(), said }));
    }
    if (change && request.headers['x-churngrid-test']) await theirs.run((sql) => sql.unsafe(change));
    return void response.end(JSON.stringify(customer));
  }
  const to = searchParams.get('to');
  await auth.sendWaiting(async (mail) => void box.push(mail));
  if (reads) return void show(mailPage(box, to));
  response.end(JSON.stringify(box.filter((m) => m.to === to)));
}).listen(Number(mailPort), '127.0.0.1');
