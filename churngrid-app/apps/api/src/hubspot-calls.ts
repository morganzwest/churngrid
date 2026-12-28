import type { Evaluations } from '@churngrid/hubspot';
import { Hono } from 'hono';
import { PerMinute, refuse } from './answers.ts';

/** From one account. What is above that comes again later, and by then there is room to call HubSpot back in time. */
const REQUESTS_A_MINUTE = 200;
type Log = (entry: { event: string } & Record<string, unknown>) => void;
/**
 * What HubSpot itself calls. It brings no cookie and no key, only a signature over what it sends (FR-131). Nothing in a
 * request is believed or looked up before that fits.
 */
export function makeHubSpotCalls(evaluations: Evaluations, log?: Log) {
  const app = new Hono();
  const requests = new PerMinute(REQUESTS_A_MINUTE);
  /** Anybody can send a forged one, so they are counted here and not in a customer's audit trail. */
  let refused = 0;
  const said = () => {
    log?.({ event: 'hubspot-requests-refused', times: refused });
    refused = 0;
  };
  const calls = {
    '/evaluate': (body: unknown) => evaluations.evaluate(body, (entry) => log?.({ ...entry })),
    '/questions': (body: unknown) => evaluations.questions(body),
  };
  for (const [path, answer] of Object.entries(calls))
    app.post(path, async (c) => {
      const body = await c.req.text();
      const { pathname, search } = new URL(c.req.url);
      const header = (name: string) => c.req.header(name);
      if (!evaluations.genuine({ method: 'POST', path: pathname + search, body, header })) {
        // Once a minute at most, however many there are
        if (!refused++) setTimeout(said, 60_000).unref();
        return refuse(c, 'sign-in-refused', 'This request was not signed by HubSpot.');
      }
      const asked = await Promise.resolve(body)
        .then(JSON.parse)
        .catch(() => undefined);
      const wait = requests.over(String(asked?.origin?.portalId));
      if (wait) {
        // HubSpot reads this in milliseconds, unlike everybody else
        c.header('retry-after', String(wait * 1000));
        return refuse(c, 'too-many-requests', `At most ${REQUESTS_A_MINUTE} requests a minute for one account.`);
      }
      return c.json(await answer(asked));
    });
  return app;
}
