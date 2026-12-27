/** The API and the worker on a throwaway database, for the console's browser tests. Its emails can be asked for. */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { Auth, type Mail } from '@churngrid/auth';
import { Inside } from '@churngrid/egress';
import { Worker } from '@churngrid/queue';
import { Copies, handlers, Sources, Uploads } from '@churngrid/sources';
import { connectStorage, prepareBuckets, Store } from '@churngrid/storage';
import { QUICK, startDatabase, startObjects, startReader } from '@churngrid/testing';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { LocalKey, Vault } from '@churngrid/vault';
import { serve } from '@hono/node-server';
import { makeApi } from '../src/app.ts';

const [address = '', port = '', mailPort = ''] = process.argv.slice(2);
const keys = makeTokenKeys();
const [t, objects, reader] = await Promise.all([startDatabase(), startObjects(), startReader(keys.publicKey)]);
const vault = new Vault(new LocalKey(randomBytes(32)));
const auth = new Auth({
  db: t.db,
  vault,
  address,
  breached: async (p) => p.includes('stolen'),
  evenMs: 100,
  passwordCost: QUICK,
});
const s3 = connectStorage(objects.connection);
await prepareBuckets(s3, { files: 'files', anchors: 'anchors' });
const store = new Store({ s3, bucket: 'files', vault, db: t.db });
const parts = { db: t.db, store, reader: new Inside(reader.address), tokens: new TokenMaker(keys.privateKey) };
const say = (entry: object) => process.stderr.write(`${JSON.stringify(entry)}\n`);
new Worker({ db: t.db, handlers: handlers(parts), pollMs: 100, againMs: 500, atOnce: 8, log: say }).start();
const services = { auth, uploads: new Uploads(parts), sources: new Sources(parts, new Copies(store)) };
serve({ fetch: makeApi({ ...services, address, log: say }).fetch, port: Number(port), hostname: '127.0.0.1' });

const box: Mail[] = [];
createServer(async (request, response) => {
  const to = new URL(request.url ?? '/', 'http://localhost').searchParams.get('to');
  await auth.sendWaiting(async (mail) => void box.push(mail));
  response.end(JSON.stringify(box.filter((m) => m.to === to)));
}).listen(Number(mailPort), '127.0.0.1');
