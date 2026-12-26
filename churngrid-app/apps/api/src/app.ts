import { createHmac, timingSafeEqual } from 'node:crypto';
import { type Auth, AuthFault, type From, type Session, type SignedIn, TooBusy } from '@churngrid/auth';
import { type ProblemKind, problem } from '@churngrid/contract';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';

export interface ApiOptions {
  auth: Auth;
  /** Where people open ChurnGrid. A change asked for by any other site is refused. */
  address: string;
  /** How many proxies of our own stand in front. The address of a person is read that many places from the end. */
  proxies?: number;
  log?: (entry: { event: string; route: string; error: string }) => void;
}
type Env = { Variables: { session: Session; secret: string } };
type C = Context<Env>;

/** `__Host-` makes a browser refuse the cookie unless it is Secure, for this host only and for every path (SEC-15). */
const COOKIE = '__Host-churngrid';
/** Given to a device that was trusted. It is worth nothing without the password (FR-16). */
const DEVICE = '__Host-churngrid-device';
const short = z.string().max(400);
const FORMS = {
  signUp: z.strictObject({ organisation: short, name: short, email: short, password: z.string().max(1000) }),
  signIn: z.strictObject({ email: short, password: z.string().max(1000) }),
  code: z.strictObject({ code: short }),
  second: z.union([
    z.strictObject({ code: short, trust: z.boolean() }),
    z.strictObject({ recovery: short, trust: z.boolean() }),
  ]),
  email: z.strictObject({ email: short }),
  link: z.strictObject({ link: short }),
  reset: z.strictObject({ link: short, password: z.string().max(1000) }),
};
const SAFE = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const;
/** Tied to one session, and useless without it. A page on another site can read neither. */
const tokenFor = (secret: string) => createHmac('sha256', secret).update('churngrid csrf').digest('base64url');
const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

export function makeApi(options: ApiOptions) {
  const { auth, log } = options;
  const origin = new URL(options.address).origin;
  const proxies = options.proxies ?? 1;
  const app = new Hono<Env>();

  const refuse = (c: C, kind: ProblemKind, detail: string, errors?: { field: string; message: string }[]) => {
    const body = problem(kind, detail, errors);
    return c.body(JSON.stringify(body), body.status as 400, { 'content-type': 'application/problem+json' });
  };
  const from = (c: C): From => {
    // Only our own proxy adds to the end. Whatever a person sent themselves is further to the left
    const passed = (c.req.header('x-forwarded-for') ?? '').split(',').map((a) => a.trim());
    const address = passed.at(-proxies) || null;
    return { address: address && address.length <= 60 ? address : null, agent: c.req.header('user-agent') };
  };
  const read = async <T>(c: C, form: z.ZodType<T>): Promise<T> => {
    const body = form.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) throw new AuthFault('form', 'The request was not understood.');
    return body.data;
  };

  app.onError((error, c) => {
    if (error instanceof TooBusy) {
      c.header('retry-after', '5');
      return refuse(c, 'too-many-requests', 'Many people are signing in at this moment. Try again in a few seconds.');
    }
    if (error instanceof AuthFault) {
      if (error.wait) c.header('retry-after', String(error.wait));
      const kind = {
        form: 'the-form-has-problems',
        refused: 'sign-in-refused',
        locked: 'too-many-requests',
        link: 'link-not-valid',
      } as const;
      return refuse(c, kind[error.kind], error.message, error.faults.length ? error.faults : undefined);
    }
    // The kind only. A message may hold what somebody typed (SEC-12)
    log?.({ event: 'request-failed', route: `${c.req.method} ${c.req.path}`, error: error.name });
    return refuse(c, 'unexpected', 'It was our fault, and nothing was changed. Try again in a minute.');
  });
  app.notFound((c) => refuse(c, 'not-found', 'There is nothing at this address.'));

  app.use(async (c, next) => {
    await next();
    c.header('cache-control', 'no-store');
    c.header('x-content-type-options', 'nosniff');
    c.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
  });
  const tooLarge = () =>
    new Response(JSON.stringify(problem('the-form-has-problems', 'This is too much to send at once.')), {
      status: 413,
      headers: { 'content-type': 'application/problem+json' },
    });
  app.use(bodyLimit({ maxSize: 64 * 1024, onError: tooLarge }));
  // A browser always says which site a change came from, and no page can alter it
  app.use(async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const json = c.req.header('content-type')?.split(';')[0]?.trim() === 'application/json';
      if (c.req.header('origin') !== origin || !json)
        return refuse(c, 'not-allowed', 'Changes can only be made from ChurnGrid itself.');
    }
    return next();
  });

  /** Lets a request through with a session, and a change only with the session's own token as well. */
  const signedIn =
    (strength: Session['strength']): MiddlewareHandler<Env> =>
    async (c, next) => {
      const secret = getCookie(c, COOKIE) ?? '';
      const session = secret ? await auth.session(secret) : undefined;
      if (!session) return refuse(c, 'sign-in-refused', 'Sign in to carry on.');
      if (strength === 'full' && session.strength !== 'full')
        return refuse(c, 'not-allowed', 'Finish signing in with your second step first.');
      if (c.req.method !== 'GET' && !same(c.req.header('x-churngrid-token') ?? '', tokenFor(secret)))
        return refuse(c, 'not-allowed', 'Reload the page and try again.');
      c.set('session', session);
      c.set('secret', secret);
      return next();
    };

  const keep = (c: C, { secret, session }: SignedIn) =>
    setCookie(c, COOKIE, secret, { ...SAFE, expires: session.expiresAt });

  app.get('/api/health', (c) => c.json({ ok: true }));

  app.post('/api/auth/sign-up', async (c) => {
    await auth.signUp(await read(c, FORMS.signUp), from(c));
    return c.json({ sent: true }, 202);
  });
  app.post('/api/auth/confirm', async (c) => c.json(await auth.confirm((await read(c, FORMS.link)).link, from(c))));
  app.post('/api/auth/sign-in', async (c) => {
    const signedIn = await auth.signIn(await read(c, FORMS.signIn), from(c), getCookie(c, DEVICE));
    keep(c, signedIn);
    return c.json({ next: signedIn.session.strength === 'full' ? 'ready' : 'second-step' });
  });
  app.post('/api/auth/second-step/begin', signedIn('password'), async (c) =>
    c.json(await auth.second.begin(c.get('session'), from(c))),
  );
  app.post('/api/auth/second-step/confirm', signedIn('password'), async (c) => {
    const { code } = await read(c, FORMS.code);
    const { recoveryCodes, ...signedIn } = await auth.second.confirm(c.get('session'), code, from(c));
    keep(c, signedIn);
    return c.json({ recoveryCodes });
  });
  app.post('/api/auth/second-step', signedIn('password'), async (c) => {
    const form = await read(c, FORMS.second);
    const given =
      'code' in form ? { kind: 'code' as const, code: form.code } : { kind: 'recovery' as const, code: form.recovery };
    const { device, ...signedIn } = await auth.second.finish(
      c.get('session'),
      { ...given, trust: form.trust },
      from(c),
    );
    keep(c, signedIn);
    if (device) setCookie(c, DEVICE, device.secret, { ...SAFE, maxAge: device.days * 24 * 60 * 60 });
    return c.json({ next: 'ready' });
  });
  app.post('/api/auth/forgot', async (c) => {
    await auth.forgot(await read(c, FORMS.email), from(c));
    return c.json({ sent: true }, 202);
  });
  app.post('/api/auth/reset', async (c) => {
    const { link, password } = await read(c, FORMS.reset);
    await auth.reset(link, password, from(c));
    return c.json({ changed: true });
  });
  app.get('/api/me', signedIn('password'), async (c) => {
    const { user } = c.get('session');
    const next = await auth.second.next(c.get('session'));
    return c.json({ name: user.name, email: user.email, ...next, token: tokenFor(c.get('secret')) });
  });
  app.get('/api/organisations', signedIn('full'), async (c) => {
    const all = await auth.organisationsOf(c.get('session').user.id);
    return c.json({ organisations: all.map(({ id, name, role }) => ({ id, name, role })) });
  });
  app.post('/api/auth/sign-out', signedIn('password'), async (c) => {
    await auth.signOut(c.get('session'), from(c));
    deleteCookie(c, COOKIE, { path: '/', secure: true });
    return c.json({ signedOut: true });
  });
  return app;
}
