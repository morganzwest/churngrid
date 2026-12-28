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
type PublicServices = Pick<Services, 'lists' | 'single'>;
export interface PublicOptions extends PublicServices {
  keys: Keys;
  proxies: number;
  /** Where this installation is, for the description of itself. */
  address: string;
  log?: ((entry: { event: string; route: string; error: string }) => void) | undefined;
}
/** A record can bring thousands of rows of other tables. */
const LARGEST = 1024 * 1024;
/** What is sent is in memory while it is scored, so one workspace may send so many at once and no more. */
const AT_ONCE = 20;
interface PublicRoute {
  /** What the key must be allowed to do. Null for any key. */
  needs: KeyPermission | null;
  path?: PublicCall['path'];
  query?: PublicCall['query'];
  body?: PublicCall['body'];
  retry?: PublicCall['retry'];
  // biome-ignore lint/suspicious/noExplicitAny: what is asked has been checked against `path`, `query` and `body`
  run: (key: Entered, asked: any, services: PublicServices) => Promise<object> | object;
}
/** How each call is answered. What it is, and the shape of the answer, are in the contract. */
const RUNS: {
  [N in PublicCallName]: (
    key: Entered,
    asked: PublicAsked<N> & { retry: Retry | undefined },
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
  'GET /goals/{goal}/runs': ({ tenant }, { path, query }, { lists }) => lists.runs(tenant, { ...path, ...query }),
  'GET /goals/{goal}/runs/{run}/scores': ({ tenant }, { path, query }, { lists }) =>
    lists.scores(tenant, { ...path, ...query }),
  'GET /goals/{goal}/models': ({ tenant }, { path, query }, { lists }) => lists.models(tenant, { ...path, ...query }),
};
export const V1_ROUTES: Record<string, PublicRoute> = Object.fromEntries(
  Object.entries(RUNS).map(([name, run]) => {
    const { needs, path, query, body, retry }: PublicCall = PUBLIC_CALLS[name as PublicCallName];
    return [name, { needs, path, query, body, retry, run }];
  }),
);

/**
 * What other systems call, with a key and nothing else. A cookie means nothing here and no other site is let in by a
 * browser, so the checks that protect somebody who is signed in are not needed.
 */
export function makePublic({ keys, proxies, log, address, ...services }: PublicOptions, routes = V1_ROUTES) {
  const app = new Hono<{ Variables: { key: Entered } }>();
  const requests = new PerMinute(REQUESTS_A_MINUTE);
  /** Wrong keys, by the address they came from. */
  const failures = new PerMinute(REQUESTS_A_MINUTE);
  /** Keys that were let in. Somebody else's wrong ones from the same office must not stop these. */
  const good = new Set<string>();
  /** How many each workspace has sent that are not answered yet. */
  const open = new Map<string, number>();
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
    const from = addressOf(c, proxies);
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
        return c.json(await run(key, { ...asked, retry }, services));
      };
      if (!given.body) return answer();
      const { workspaceId } = key.tenant;
      const now = open.get(workspaceId) ?? 0;
      if (now >= AT_ONCE) slower(1, `At most ${AT_ONCE} requests at once for one workspace.`);
      open.set(workspaceId, now + 1);
      try {
        return (await largest(c, async () => {})) ?? (await answer());
      } finally {
        const left = (open.get(workspaceId) ?? 1) - 1;
        if (left > 0) open.set(workspaceId, left);
        else open.delete(workspaceId);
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
          : [{ field: issue.path.join('.'), message: issue.message }],
      ),
  });
}
