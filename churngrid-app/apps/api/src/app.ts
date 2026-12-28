import { createHmac, timingSafeEqual } from 'node:crypto';
import { AuthFault, type From, type Outcome, type Place, type Session, type SignedIn, TooBusy } from '@churngrid/auth';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@churngrid/auth/passkeys';
import { can, Fault, NOT_SAID, OPEN_FAULTS, PERMISSIONS, type Permission, problem, whoCan } from '@churngrid/contract';
import { PIECE } from '@churngrid/sources';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { addressOf, refuse } from './answers.ts';
import { makeHubSpotCalls } from './hubspot-calls.ts';
import { leave, ROUTES, TRIP } from './organisations.ts';
import { inside, type Services } from './route.ts';
import { makeScim, SCIM } from './scim.ts';
import { makePublic } from './v1.ts';

export interface ApiOptions extends Services {
  /** Where people open ChurnGrid. A change asked for by any other site is refused. */
  address: string;
  /** How many proxies of our own stand in front. The address of a person is read that many places from the end. */
  proxies?: number;
  log?: (entry: { event: string } & Record<string, unknown>) => void;
}
type Env = { Variables: { session: Session; secret: string } };
type C = Context<Env>;

/** What a browser says a passkey answered. The library looks inside, so this only checks the outline. */
const passkeyAnswer = <T>() =>
  z.looseObject({
    id: z.string().max(1400),
    type: z.literal('public-key'),
    response: z.looseObject({}),
  }) as unknown as z.ZodType<T>;
/** `__Host-` makes a browser refuse the cookie unless it is Secure, for this host only and for every path (SEC-15). */
const COOKIE = '__Host-churngrid';
/** Given to a device that was trusted. It is worth nothing without the password (FR-16). */
const DEVICE = '__Host-churngrid-device';
const short = z.string().max(400);
const FORMS = {
  signUp: z.strictObject({ organisation: short, name: short, email: short, password: z.string().max(1000) }),
  signIn: z.strictObject({ email: short, password: z.string().max(1000) }),
  code: z.strictObject({ code: short }),
  again: z.union([z.strictObject({ code: short }), z.strictObject({ recovery: short })]),
  passkey: z.strictObject({ answer: passkeyAnswer<AuthenticationResponseJSON>() }),
  newPasskey: z.strictObject({ name: short, answer: passkeyAnswer<RegistrationResponseJSON>() }),
  name: z.strictObject({ name: short }),
  id: z.strictObject({ id: short }),
  nothing: z.strictObject({}),
  second: z.union([
    z.strictObject({ code: short, trust: z.boolean() }),
    z.strictObject({ recovery: short, trust: z.boolean() }),
  ]),
  email: z.strictObject({ email: short }),
  link: z.strictObject({ link: short }),
  join: z.strictObject({ link: short, name: short.optional(), password: z.string().max(1000).optional() }),
  reset: z.strictObject({ link: short, password: z.string().max(1000) }),
};
const SAFE = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const;
/** Tied to one session, and useless without it. A page on another site can read neither. */
const tokenFor = (secret: string) => createHmac('sha256', secret).update('churngrid csrf').digest('base64url');
/** The only thing that is not sent as JSON: one piece of a file. */
const PIECES = '/api/organisations/:org/workspaces/:workspace/uploads/:upload/pieces/:number';
const aPiece = (c: C) => c.req.method === 'PUT' && /^\/api\/organisations\/.+\/pieces\/\d{1,4}$/.test(c.req.path);
/** The only change that another site may ask for: a company's identity provider answers with a form (FR-22). */
const aSignOn = (c: C) => c.req.method === 'POST' && /^\/api\/sign-on\/\w{1,40}\/saml$/.test(c.req.path);
/** Each is held in memory until storage has it, so only so many at once in one process. */
const PIECES_AT_ONCE = 24;
const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

const codeOf = (form: { code: string } | { recovery: string }) =>
  'code' in form ? ({ kind: 'code', code: form.code } as const) : ({ kind: 'recovery', code: form.recovery } as const);

export function makeApi(options: ApiOptions) {
  const { auth, log } = options;
  const origin = new URL(options.address).origin;
  const proxies = options.proxies ?? 1;
  const app = new Hono<Env>();

  const from = (c: C): From => ({ address: addressOf(c, proxies), agent: c.req.header('user-agent') });
  const understood = <T>(form: z.ZodType<T>, given: unknown): T => {
    const body = form.safeParse(given);
    if (!body.success) throw new AuthFault('form', 'The request was not understood.');
    return body.data;
  };
  const read = async <T>(c: C, form: z.ZodType<T>) => understood(form, await c.req.json().catch(() => undefined));

  app.onError((error, c) => {
    if (error instanceof TooBusy) {
      c.header('retry-after', '5');
      return refuse(c, 'too-many-requests', 'Many people are signing in at this moment. Try again in a few seconds.');
    }
    if (error instanceof Fault) {
      if (error.wait) c.header('retry-after', String(error.wait));
      return refuse(c, error.kind, error.message, error.errors.length ? error.errors : undefined);
    }
    if (error instanceof AuthFault) {
      if (error.wait) c.header('retry-after', String(error.wait));
      const kind = {
        form: 'the-form-has-problems',
        // Somebody who is signed in stays so, whatever was refused
        refused: c.get('session')?.strength === 'full' ? 'not-allowed' : 'sign-in-refused',
        locked: 'too-many-requests',
        link: 'link-not-valid',
        again: 'confirm-it-is-you',
      } as const;
      return refuse(c, kind[error.kind], error.message, error.faults.length ? error.faults : undefined);
    }
    // Somebody closed the page or lost the connection halfway. Nobody is left to answer, and nothing is wrong here
    if (c.req.raw.signal.aborted) return c.body(null, 400);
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
  // A directory brings a token and no cookie, so what follows is not about it
  app.route(SCIM, makeScim({ auth, address: options.address, from, log }));
  const tooLarge = () =>
    new Response(
      JSON.stringify({ ...problem('the-form-has-problems', 'This is too much to send at once.'), status: 413 }),
      {
        status: 413,
        headers: { 'content-type': 'application/problem+json' },
      },
    );
  const [small, answer, large] = [64 * 1024, 256 * 1024, PIECE].map((maxSize) =>
    bodyLimit({ maxSize, onError: tooLarge }),
  );
  app.use((c, next) => (aPiece(c) ? large : aSignOn(c) ? answer : small)?.(c, next) ?? next());
  // Before what follows, which is about browsers and people
  app.route('/v1', makePublic({ keys: options.keys, lists: options.lists, proxies, log, address: origin }));
  app.route('/api/hubspot', makeHubSpotCalls(options.evaluations, log));
  // A browser always says which site a change came from, and no page can alter it
  app.use(async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !aSignOn(c)) {
      const type = c.req.header('content-type')?.split(';')[0]?.trim();
      if (c.req.header('origin') !== origin || type !== (aPiece(c) ? 'application/octet-stream' : 'application/json'))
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
  app.post('/api/auth/invitation', async (c) =>
    c.json(await auth.organisations.look((await read(c, FORMS.link)).link)),
  );
  app.post('/api/auth/invitation/accept', async (c) => {
    const { link, name = '', password = '' } = await read(c, FORMS.join);
    await auth.organisations.accept(link, { name, password }, from(c));
    return c.json({ joined: true });
  });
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
    const given = codeOf(form);
    const { device, ...signedIn } = await auth.second.finish(
      c.get('session'),
      { ...given, trust: form.trust },
      from(c),
    );
    keep(c, signedIn);
    if (device) setCookie(c, DEVICE, device.secret, { ...SAFE, maxAge: device.days * 24 * 60 * 60 });
    return c.json({ next: 'ready' });
  });
  app.post('/api/auth/passkey/begin', async (c) => c.json(await auth.passkeys.beginSignIn(from(c))));
  app.post('/api/auth/passkey', async (c) => {
    keep(c, await auth.passkeys.signIn((await read(c, FORMS.passkey)).answer, from(c)));
    return c.json({ next: 'ready' });
  });

  app.post('/api/auth/sign-on', async (c) =>
    leave(await auth.signOn.begin((await read(c, FORMS.email)).email, from(c))),
  );
  /** Somebody comes back from a provider. They get a page and not JSON, with a reason only if it is theirs to know. */
  const comeBack = async (c: C, answer: { saml: string } | { oidc: string }) => {
    const refused = (why: string) => c.redirect(`/sign-in?sign-on=${why}`, 303);
    const secret = getCookie(c, TRIP) ?? '';
    deleteCookie(c, TRIP, { path: '/', secure: true });
    let done: Outcome;
    try {
      done = await auth.signOn.finish(c.req.param('org') ?? '', secret, answer, from(c));
    } catch (error) {
      log?.({ event: 'request-failed', route: 'sign-on', error: error instanceof Error ? error.name : 'unknown' });
      return refused(NOT_SAID);
    }
    const { kind, fault, signedIn } = done;
    if (signedIn) keep(c, signedIn);
    if (kind !== 'sign-in') return c.redirect(`/sign-on?kind=${kind}&outcome=${fault ?? 'ok'}`, 303);
    if (!fault) return c.redirect('/workspaces', 303);
    return refused(OPEN_FAULTS.includes(fault) ? fault : NOT_SAID);
  };
  app.get('/api/sign-on/:org/oidc', (c) => comeBack(c, { oidc: new URL(c.req.url).search }));
  app.post('/api/sign-on/:org/saml', async (c) => {
    const { SAMLResponse } = await c.req.parseBody().catch(() => ({ SAMLResponse: '' }));
    return comeBack(c, { saml: typeof SAMLResponse === 'string' ? SAMLResponse : '' });
  });

  // Before a risky change (FR-18). Whatever makes one calls `auth.recentlyProved`, and this answers it
  app.post('/api/auth/again', signedIn('full'), async (c) => {
    await auth.second.again(c.get('session'), codeOf(await read(c, FORMS.again)), from(c));
    return c.json({ confirmed: true });
  });
  app.post('/api/auth/again/company/begin', signedIn('full'), async (c) =>
    leave(await auth.signOn.beginAgain(c.get('session'), from(c))),
  );
  app.post('/api/auth/again/passkey/begin', signedIn('full'), async (c) =>
    c.json(await auth.passkeys.beginAgain(c.get('session'))),
  );
  app.post('/api/auth/again/passkey', signedIn('full'), async (c) => {
    await auth.passkeys.again(c.get('session'), (await read(c, FORMS.passkey)).answer, from(c));
    return c.json({ confirmed: true });
  });

  app.get('/api/account', signedIn('full'), async (c) => c.json(await auth.account.read(c.get('session'))));
  app.post('/api/account/passkeys/begin', signedIn('full'), async (c) =>
    c.json(await auth.passkeys.beginAdd(c.get('session'), (await read(c, FORMS.name)).name)),
  );
  app.post('/api/account/passkeys', signedIn('full'), async (c) => {
    await auth.passkeys.add(c.get('session'), await read(c, FORMS.newPasskey), from(c));
    return c.json({ added: true });
  });
  app.post('/api/account/passkeys/remove', signedIn('full'), async (c) => {
    await auth.passkeys.remove(c.get('session'), (await read(c, FORMS.id)).id, from(c));
    return c.json({ removed: true });
  });
  app.post('/api/account/recovery-codes', signedIn('full'), async (c) => {
    await read(c, FORMS.nothing);
    return c.json({ recoveryCodes: await auth.second.newCodes(c.get('session'), from(c)) });
  });
  app.post('/api/account/devices/remove', signedIn('full'), async (c) => {
    await auth.account.forgetDevice(c.get('session'), (await read(c, FORMS.id)).id, from(c));
    return c.json({ removed: true });
  });
  app.post('/api/account/sessions/end', signedIn('full'), async (c) => {
    // One of them, or every other one
    const { id } = await read(c, FORMS.id.partial());
    return c.json({ ended: await auth.account.endSessions(c.get('session'), from(c), id) });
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
    const through = Boolean(c.get('session').through);
    return c.json({
      id: user.id,
      name: user.name,
      email: user.email,
      ...next,
      through,
      token: tokenFor(c.get('secret')),
    });
  });
  app.get('/api/organisations', signedIn('full'), async (c) =>
    c.json({ organisations: await auth.organisations.list(c.get('session'), from(c)) }),
  );
  /** Opens the organisation and perhaps a workspace in it, if this person's role may do this there. */
  const enter = async (c: C, needs: Permission, org: string, workspace?: string): Promise<Place | Response> => {
    let place = await auth.organisations.enter(c.get('session'), org, from(c));
    if (place && workspace !== undefined) place = await auth.organisations.open(place, workspace);
    if (!place) return refuse(c, 'not-found', 'There is nothing at this address.');
    if (can(place.role, needs)) return place;
    await auth.organisations.denied(place, PERMISSIONS[needs].allows);
    return refuse(c, 'not-allowed', whoCan(needs));
  };
  let pieces = 0;
  app.put(PIECES, signedIn('full'), async (c) => {
    const place = await enter(c, 'build', c.req.param('org'), c.req.param('workspace'));
    if (place instanceof Response) return place;
    if (pieces >= PIECES_AT_ONCE)
      throw new Fault('too-many-requests', 'Many files are arriving at this moment.', { wait: 2 });
    pieces++;
    try {
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      await options.uploads.piece(inside(place), c.req.param('upload'), Number(c.req.param('number')), bytes);
    } finally {
      pieces--;
    }
    return c.json({ kept: true });
  });
  for (const [name, { needs, form, run }] of Object.entries(ROUTES)) {
    const [method = '', path = ''] = name.split(' ');
    app.on(method, `/api/organisations/:org${path}`, signedIn('full'), async (c) => {
      const workspace = path.includes(':workspace') ? (c.req.param('workspace') ?? '') : undefined;
      const place = await enter(c, needs, c.req.param('org') ?? '', workspace);
      if (place instanceof Response) return place;
      const answer = await run(
        options,
        place,
        method === 'GET' ? understood(form, c.req.query()) : await read(c, form),
      );
      return answer instanceof Response ? answer : c.json(answer);
    });
  }
  app.post('/api/auth/sign-out', signedIn('password'), async (c) => {
    await auth.signOut(c.get('session'), from(c));
    deleteCookie(c, COOKIE, { path: '/', secure: true });
    return c.json({ signedOut: true });
  });
  return app;
}
