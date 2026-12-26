/** The API on a throwaway database, for the console's browser tests. Its emails are kept and can be asked for. */
import { createServer } from 'node:http';
import { Auth, type Mail } from '@churngrid/auth';
import { startDatabase } from '@churngrid/testing';
import { serve } from '@hono/node-server';
import { makeApi } from '../src/app.ts';

const [address = '', port = '', mailPort = ''] = process.argv.slice(2);
const t = await startDatabase();
const auth = new Auth({ db: t.db, address, breached: async (p) => p.includes('stolen'), evenMs: 100 });
const say = (entry: object) => process.stderr.write(`${JSON.stringify(entry)}\n`);
serve({ fetch: makeApi({ auth, address, log: say }).fetch, port: Number(port), hostname: '127.0.0.1' });

const box: Mail[] = [];
createServer(async (request, response) => {
  const to = new URL(request.url ?? '/', 'http://localhost').searchParams.get('to');
  await auth.sendWaiting(async (mail) => void box.push(mail));
  response.end(JSON.stringify(box.filter((m) => m.to === to)));
}).listen(Number(mailPort), '127.0.0.1');
