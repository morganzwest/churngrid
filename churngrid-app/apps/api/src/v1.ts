import { createHash } from 'node:crypto';
import {
  Fault,
  type KeyPermission,
  openApi,
  PUBLIC_CALLS,
  type PublicAnswer,
  type PublicAsked,
  type PublicCall,
  type PublicCallName,
  REQUESTS_A_MINUTE,
} from '@churngrid/contract';
import { badKey, type Entered, type Keys, printOf } from '@churngrid/keys';
import { forOthers, type Retry } from '@churngrid/scores';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { routePath } from 'hono/route';
import { addressOf, PerMinute, refuse, tooLarge, waiting } from './answers.ts';
import type { Services } from './route.ts';

/** What the calls are answered from. */
type PublicServices = Pick<Services, 'batches' | 'lists' | 'records' | 'single'>;
export interface PublicOptions extends PublicServices {
  keys: Keys;
  /** Where this installation is, for the description of itself. */
  address: string;
  log?: ((entry: { event: string; route: string; error?: string; ms?: number }) => void) | undefined;
}
/** A record can bring thousands of rows of other tables. */
const LARGEST = 1024 * 1024;
/** What is sent is in memory while it is scored, so one workspace may send so many at once and no more. */
const AT_ONCE = 20;
/** Of 100 scores, 99 come within this many milliseconds (NFR-1). */
const SLOW = 800;
/** Lines take a while to arrive and up to 20 MB of memory for each request, so there are fewer: of one workspace, and of all. */
const [LINES_AT_ONCE, ALL_LINES_AT_ONCE] = [3, 12];
interface PublicRoute {
  /** What the key must be allowed to do. Null for any key. */
  needs: KeyPermission | null;
  path?: PublicCall['path'];
  query?: PublicCall['query'];
  body?: PublicCall['body'];
  lines?: PublicCall['lines'];
  retry?: PublicCall['retry'];
  // biome-ignore lint/suspicious/noExplicitAny: what is asked has been checked against `path`, `query` and `body`
  run: (key: Entered, asked: any, services: PublicServices) => Promise<object> | object;
}
/** Many records on their way in. How to know them again is only known once all have been read. */
interface Lines {
  lines: AsyncIterable<Uint8Array>;
  /** The part of `retry` that is known from the start. */
  again: Retry['key'] | undefined;
  retry: () => Retry | undefined;
}
/** How each call is answered. What it is, and the shape of the answer, are in the contract. */
const RUNS: {
  [N in PublicCallName]: (
    key: Entered,
    asked: PublicAsked<N> & { retry: Retry | undefined; sent: Lines },
    services: PublicServices,
  ) => PublicAnswer<N> | Promise<PublicAnswer<N>>;
} = {
  'GET /key': ({ id, name, tenant, workspace, can, expiresAt }) => ({
    id,
    name,
    workspace: { id: tenant.workspaceId, name: workspace },
    permissions: can,
    expires_at: expiresAt.toISOString(),
  }),
  'POST /goals/{goal}/scores': async ({ tenant }, { path, query, body, retry }, { single }) => {
    const { record_id: id, record, related = {} } = body;
    const asked = record ? { sent: { record, related } } : { id };
    return forOthers(await single.score(tenant, { ...path, ...asked, retry }), query.reasons);
  },
  'GET /goals/{goal}/scores/{record_id}': async ({ tenant }, { path, query }, { single }) =>
    forOthers(await single.latest(tenant, { goal: path.goal, id: path.record_id }), query.reasons),
  'POST /goals/{goal}/batches': ({ tenant }, { path, sent }, { batches }) => batches.send(tenant, { ...path, ...sent }),
  'GET /goals/{goal}/batches/{batch}': ({ tenant }, { path, query }, { batches }) =>
    batches.read(tenant, { ...path, ...query }),
  'GET /goals/{goal}/runs': ({ tenant }, { path, query }, { lists }) => lists.runs(tenant, { ...path, ...query }),
  'GET /goals/{goal}/runs/{run}/scores': ({ tenant }, { path, query }, { lists }) =>
    lists.scores(tenant, { ...path, ...query }),
  'PUT /tables/{table}/records/{id}': ({ tenant }, { path, body }, { records }) =>
    records.put(tenant, { ...path, ...body }),
  'GET /goals/{goal}/models': ({ tenant }, { path, query }, { lists }) => lists.models(tenant, { ...path, ...query }),
};
export const V1_ROUTES: Record<string, PublicRoute> = Object.fromEntries(
  Object.entries(RUNS).map(([name, run]) => {
    const { needs, path, query, body, lines, retry }: PublicCall = PUBLIC_CALLS[name as PublicCallName];
    return [name, { needs, path, query, body, lines, retry, run }];
  }),
);

/**
 * What other systems call, with a key and nothing else. A cookie means nothing here and no other site is let in by a
 * browser, so the checks that protect somebody who is signed in are not needed.
 */
export function makePublic({ keys, log, address, ...services }: PublicOptions, routes = V1_ROUTES) {
  const app = new Hono<{ Variables: { key: Entered } }>();
  const requests = new PerMinute(REQUESTS_A_MINUTE);
  /** Wrong keys, by the address they came from. */
  const failures = new PerMinute(REQUESTS_A_MINUTE);
  /** Keys that were let in. Somebody else's wrong ones from the same office must not stop these. */
  const good = new Set<string>();
  /** How many each workspace has sent that are not answered yet. */
  const open = new Map<string, number>();
  let lines = 0;
  const largest = bodyLimit({ maxSize: LARGEST, onError: tooLarge });

  app.onError((error, c) => {
    if (error instanceof Fault) {
      if (error.wait) c.header('retry-after', String(error.wait));
      if (error.kind === 'bad-key') c.header('www-authenticate', 'Bearer');
      return refuse(c, error.kind, error.message, error.errors.length ? error.errors : undefined);
    }
    if (c.req.raw.signal.aborted) return c.body(null, 400);
    // The route as it is written here. A path that was asked for may hold the ID of a record
    log?.({ event: 'request-failed', route: `${c.req.method} ${routePath(c)}`, error: error.name });
    return refuse(c, 'unexpected', 'It was our fault, and nothing was changed. Try again in a minute.');
  });
  const slower = (wait: number | undefined, why: string) => {
    if (wait) throw new Fault('too-many-requests', `${why} ${waiting(wait)}`, { wait });
  };
  const TOO_MANY = `At most ${REQUESTS_A_MINUTE} requests a minute for one key.`;
  // It says nothing about anybody, and a program that reads it has no key yet
  const description = openApi(address);
  app.get('/openapi.json', (c) => c.json(description));
  app.use(async (c, next) => {
    const from = addressOf(c);
    const [, given = ''] = /^Bearer +(\S+) *$/i.exec(c.req.header('authorization') ?? '') ?? [];
    // Something that cannot be a key costs nothing to refuse, so any page on the web may send it as often as it likes
    const print = printOf(given)?.toString('hex');
    if (!print) throw badKey();
    const known = good.has(print);
    if (known) slower(requests.over(print), TOO_MANY);
    else if (from) slower(failures.wait(from), 'Too many wrong keys came from your address.');
    const key = await keys.enter(given, from).catch((error) => {
      if (error instanceof Fault) {
        good.delete(print);
        if (from) failures.over(from);
      }
      throw error;
    });
    // A key that nobody made is never counted, or made-up ones could fill the memory
    if (!known) requests.over(print);
    good.add(print);
    c.set('key', key);
    return next();
  });
  for (const [name, { needs, run, ...given }] of Object.entries(routes)) {
    const [method = '', path = ''] = name.split(' ');
    app.on(method, path.replaceAll(/\{(\w+)\}/g, ':$1'), async (c) => {
      const key = c.get('key');
      if (needs) await keys.needs(key, needs);
      const answer = async () => {
        const asked = {
          path: checked(given.path, c.req.param()),
          query: checked(given.query, c.req.query()),
          body: given.body && checked(given.body, await c.req.json().catch(noJson)),
        };
        const retry = given.retry && retryOf(c.req.header('idempotency-key'), [name, asked]);
        const sent = given.lines && linesIn(c.req.raw, retry);
        const began = performance.now();
        const found = await run(key, { ...asked, retry, sent }, services);
        const ms = Math.round(performance.now() - began);
        if (given.body && ms > SLOW) log?.({ event: 'answer-slow', route: name, ms });
        return c.json(found, sent ? 202 : 200);
      };
      if (!given.body && !given.lines) return answer();
      // Whoever sends many slowly does not take the places of single records
      const [who, most] = given.lines
        ? [`${key.tenant.workspaceId} lines`, LINES_AT_ONCE]
        : [key.tenant.workspaceId, AT_ONCE];
      const now = open.get(who) ?? 0;
      if (now >= most) slower(given.lines ? 10 : 1, `At most ${most} requests at once for one workspace.`);
      if (given.lines && lines >= ALL_LINES_AT_ONCE) slower(10, 'Many records are arriving at this moment.');
      open.set(who, now + 1);
      if (given.lines) lines++;
      try {
        // Lines are never all in memory, and whoever reads them stops when there are too many
        return (given.lines ? undefined : await largest(c, async () => {})) ?? (await answer());
      } finally {
        if (given.lines) lines--;
        const left = (open.get(who) ?? 1) - 1;
        if (left > 0) open.set(who, left);
        else open.delete(who);
      }
    });
  }
  app.all('*', (c) => refuse(c, 'not-found', 'There is nothing at this address.'));
  return app;
}
const noJson = () => {
  throw new Fault('the-form-has-problems', 'Send the body as JSON.');
};
function retryOf(key: string | undefined, asked: unknown): Retry | undefined {
  if (key === undefined) return;
  if (!/^[\x21-\x7e]([\x20-\x7e]{0,198}[\x21-\x7e])?$/.test(key))
    throw new Fault('the-form-has-problems', 'Fix what is listed and ask again.', {
      errors: [{ field: 'Idempotency-Key', message: 'Use 1 to 200 plain letters, digits and signs.' }],
    });
  const print = (...parts: string[]) => createHash('sha256').update(parts.join('\n')).digest();
  // What was asked for is easy to guess, and so is not kept without the key
  return { key: print(key), asked: print(key, JSON.stringify(asked)) };
}
function linesIn({ body }: Request, retry: Retry | undefined): Lines {
  const all = createHash('sha256');
  async function* lines() {
    // Node can go through one, whatever the types of the web say
    for await (const piece of (body ?? []) as unknown as AsyncIterable<Uint8Array>) {
      all.update(piece);
      yield piece;
    }
  }
  // It can be asked for twice, and the hash cannot
  let asked: Buffer | undefined;
  return {
    lines: lines(),
    again: retry?.key,
    retry: () => {
      if (!retry) return;
      // The key is in there already
      asked ??= createHash('sha256').update(retry.asked).update(all.digest()).digest();
      return { ...retry, asked };
    },
  };
}
const MOST_ERRORS = 50;
/** Every field that is wrong is said, and not only the first. */
function checked(shape: PublicCall['body'], given: unknown) {
  if (!shape) return;
  const { data, error } = shape.safeParse(given);
  if (!error) return data;
  throw new Fault('the-form-has-problems', 'Fix what is listed and ask again.', {
    errors: error.issues
      .slice(0, MOST_ERRORS)
      .flatMap((issue) =>
        issue.code === 'unrecognized_keys'
          ? issue.keys
              .slice(0, MOST_ERRORS)
              .map((field) => ({ field: field.slice(0, 200), message: 'There is nothing of this name here.' }))
          : [{ field: issue.path.join('.'), message: issue.path.length > 0 ? issue.message : 'Send a JSON object.' }],
      ),
  });
}
