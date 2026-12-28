import { Fault, type KeyPermission } from '@churngrid/contract';
import { badKey, type Entered, type Keys, printOf } from '@churngrid/keys';
import { Hono } from 'hono';
import { routePath } from 'hono/route';
import { addressOf, PerMinute, refuse } from './answers.ts';

export interface PublicOptions {
  keys: Keys;
  proxies: number;
  log?: ((entry: { event: string; route: string; error: string }) => void) | undefined;
}
interface PublicRoute {
  /** What the key must be allowed to do. Null for any key. */
  needs: KeyPermission | null;
  run: (key: Entered) => Promise<object> | object;
}
/** In a minute, for one key, and for wrong keys from one address (SEC-17). */
const REQUESTS = 600;

/** Everything under `/v1` (13.1 in the plan). */
export const V1_ROUTES: Record<string, PublicRoute> = {
  'GET /key': {
    needs: null,
    run: ({ id, name, tenant, workspace, can, expiresAt }) => ({
      id,
      name,
      workspace: { id: tenant.workspaceId, name: workspace },
      permissions: can,
      expires_at: expiresAt,
    }),
  },
};

/**
 * What other systems call, with a key and nothing else. A cookie means nothing here and no other site is let in by a
 * browser, so the checks that protect somebody who is signed in are not needed.
 */
export function makePublic({ keys, proxies, log }: PublicOptions, routes = V1_ROUTES) {
  const app = new Hono<{ Variables: { key: Entered } }>();
  const requests = new PerMinute(REQUESTS);
  const failures = new PerMinute(REQUESTS);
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
  const TOO_MANY = `At most ${REQUESTS} requests a minute for one key.`;
  app.use(async (c, next) => {
    const address = addressOf(c, proxies);
    const [, given = ''] = /^Bearer +(\S+) *$/i.exec(c.req.header('authorization') ?? '') ?? [];
    // Something that cannot be a key costs nothing to refuse, so any page on the web may send it as often as it likes
    const print = printOf(given)?.toString('hex');
    if (!print) throw badKey();
    const known = good.has(print);
    if (known) slower(requests.over(print), TOO_MANY);
    else if (address) slower(failures.wait(address), 'Too many wrong keys came from your address.');
    const key = await keys.enter(given, address).catch((error) => {
      if (error instanceof Fault) {
        good.delete(print);
        if (address) failures.over(address);
      }
      throw error;
    });
    // A key that nobody made is never counted, or made-up ones could fill the memory
    if (!known) requests.over(print);
    good.add(print);
    c.set('key', key);
    return next();
  });
  for (const [name, { needs, run }] of Object.entries(routes)) {
    const [method = '', path = ''] = name.split(' ');
    app.on(method, path, async (c) => {
      const key = c.get('key');
      if (needs) await keys.needs(key, needs);
      return c.json(await run(key));
    });
  }
  app.all('*', (c) => refuse(c, 'not-found', 'There is nothing at this address.'));
  return app;
}
