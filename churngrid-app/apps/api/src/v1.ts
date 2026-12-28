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
import { Hono } from 'hono';
import { routePath } from 'hono/route';
import { addressOf, PerMinute, refuse } from './answers.ts';
import type { Services } from './route.ts';

/** What the calls are answered from. */
type PublicServices = Pick<Services, 'lists'>;
export interface PublicOptions extends PublicServices {
  keys: Keys;
  proxies: number;
  /** Where this installation is, for the description of itself. */
  address: string;
  log?: ((entry: { event: string; route: string; error: string }) => void) | undefined;
}
interface PublicRoute {
  /** What the key must be allowed to do. Null for any key. */
  needs: KeyPermission | null;
  path?: PublicCall['path'];
  query?: PublicCall['query'];
  // biome-ignore lint/suspicious/noExplicitAny: what is asked has been checked against `path` and `query`
  run: (key: Entered, asked: any, services: PublicServices) => Promise<object> | object;
}
/** How each call is answered. What it is, and the shape of the answer, are in the contract. */
const RUNS: {
  [N in PublicCallName]: (
    key: Entered,
    asked: PublicAsked<N>,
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
  'GET /goals/{goal}/runs': ({ tenant }, { path, query }, { lists }) => lists.runs(tenant, { ...path, ...query }),
  'GET /goals/{goal}/runs/{run}/scores': ({ tenant }, { path, query }, { lists }) =>
    lists.scores(tenant, { ...path, ...query }),
};
export const V1_ROUTES: Record<string, PublicRoute> = Object.fromEntries(
  Object.entries(RUNS).map(([name, run]) => {
    const { needs, path, query }: PublicCall = PUBLIC_CALLS[name as PublicCallName];
    return [name, { needs, path, query, run }];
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
    if (wait) throw new Fault('too-many-requests', `${why} Wait ${wait} seconds and try again.`, { wait });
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
      const asked = { path: checked(given.path, c.req.param()), query: checked(given.query, c.req.query()) };
      return c.json(await run(key, asked, services));
    });
  }
  app.all('*', (c) => refuse(c, 'not-found', 'There is nothing at this address.'));
  return app;
}
/** Every field that is wrong is said, and not only the first. */
function checked(shape: PublicCall['path'], given: object) {
  if (!shape) return;
  const { data, error } = shape.safeParse(given);
  if (!error) return data;
  throw new Fault('the-form-has-problems', 'Fix what is listed and ask again.', {
    errors: error.issues.flatMap((issue) =>
      issue.code === 'unrecognized_keys'
        ? issue.keys.map((field) => ({ field, message: 'There is nothing of this name here.' }))
        : [{ field: issue.path.join('.'), message: issue.message }],
    ),
  });
}
