import { randomBytes } from 'node:crypto';
import { type Asked, type Said, startStandIn } from './stand-in.ts';

export const secret = (what: string) => `made-up-${what}-${randomBytes(12).toString('hex')}`;
/** What a test can turn on the stand-in for any accounting system. */
export const turns = () => ({
  app: { id: 'MADEUPCLIENTID', secret: secret('secret') },
  /** Every request that arrived, by method and path. */
  asked: [] as string[],
  /** Those that would have changed something in the books. */
  written: [] as string[],
  /** Answers with this status instead, or hangs up for 0. */
  fault: undefined as number | undefined,
  /** How many more questions it answers before it wants a pause of so many seconds. */
  allows: Number.POSITIVE_INFINITY,
  pause: 1,
  /** How long an access token lasts, in seconds. */
  lasts: 1800,
});

/** The part of a stand-in that hands out tokens, as OAuth 2.0 has it. `G` is whatever somebody approved. */
export async function startTokens<G>(
  there: ReturnType<typeof turns>,
  /** `form`: the app says there who it is, and not in a header. */
  at: {
    host: string;
    path: string;
    app?: 'form';
    access?: (grant: G) => string;
    /** A refresh token goes on, and no other is given with the next access token. */
    keeps?: boolean;
  },
) {
  const codes = new Map<string, G>();
  const refreshes = new Map<string, G>();
  const accesses = new Map<string, { grant: G; until: number }>();
  const hand = (grant: G, renewed: boolean): Said => {
    const access_token = at.access?.(grant) ?? secret('access');
    accesses.set(access_token, { grant, until: Date.now() + there.lasts * 1000 });
    const body = { access_token, expires_in: there.lasts, token_type: 'bearer' };
    if (renewed && at.keeps) return { status: 200, body };
    const refresh_token = secret('refresh');
    refreshes.set(refresh_token, grant);
    return { status: 200, body: { ...body, refresh_token } };
  };
  const others = new Map<string, (form: URLSearchParams) => Said>();
  const isApp = ({ headers, body }: Asked) => {
    const { id, secret } = there.app;
    const form = new URLSearchParams(body);
    return at.app
      ? form.get('client_id') === id && form.get('client_secret') === secret
      : headers.authorization === `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
  };
  const service = await startStandIn(at.host, (asked) => {
    there.asked.push(`${asked.method} ${asked.url.pathname}`);
    if (there.fault !== undefined) return there.fault ? { status: there.fault } : undefined;
    const other = others.get(asked.url.pathname);
    if (asked.method !== 'POST' || (asked.url.pathname !== at.path && !other)) return { status: 404 };
    // Whoever has a token may end it at Google, without saying which app they are
    if (!isApp(asked) && !(other && at.keeps)) return { status: 401, body: { error: 'invalid_client' } };
    const form = new URLSearchParams(asked.body);
    if (other) return other(form);
    const renewed = form.get('grant_type') === 'refresh_token';
    const [from, given] = renewed ? [refreshes, form.get('refresh_token') ?? ''] : [codes, form.get('code') ?? ''];
    const grant = from.get(given);
    // Each of them works once
    if (!(renewed && at.keeps)) from.delete(given);
    return grant === undefined ? { status: 400, body: { error: 'invalid_grant' } } : hand(grant, renewed);
  });
  return {
    service,
    isApp,
    /** Something else that this address does for the app. */
    also: (path: string, answer: (form: URLSearchParams) => Said) => others.set(path, answer),
    /** Somebody approved this, and goes back with a code. */
    code: (grant: G) => {
      const code = secret('code');
      codes.set(code, grant);
      return code;
    },
    /** What the token of a request opens, if it still does. */
    opens: ({ headers }: Asked): G | undefined => {
      const found = accesses.get(headers.authorization?.replace('Bearer ', '') ?? '');
      return found && found.until >= Date.now() ? found.grant : undefined;
    },
    refreshes,
    accesses,
  };
}
