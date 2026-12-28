import {
  type Auth,
  attributeName,
  type Caller,
  type FoundGroup,
  type FoundUser,
  type From,
  GROUP,
  type Page,
  type Resources,
  ScimFault,
  USER,
} from '@churngrid/auth';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { RESOURCE_TYPES, SCHEMAS, SERVICE_PROVIDER } from './scim-schemas.ts';
import { type Fair, Turns } from './turns.ts';

/** SCIM 2.0 for a company's directory (FR-25), as RFC 7643 and 7644 describe it. The rules are in `packages/auth`. */
interface Options {
  auth: Auth;
  address: string;
  from: (c: Context) => From;
  log: ((entry: { event: string; route: string; error: string }) => void) | undefined;
}
type Env = { Variables: { caller: Caller } };
type C = Context<Env>;
type Json = Record<string, unknown>;

export const SCIM = '/scim/v2';
/** A group is sent with everybody in it, and they may be thousands. */
const LARGEST = 1024 * 1024;
const MOST_AT_ONCE = 200;
const MOST_NAMES = 40;
/** Directories send one request after another. Entra ID keeps to about 25 a second, and waits when it is told to. */
const FAIR: Fair = { atOnce: 2, waiting: 20, perMinute: 1200 };
const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const TYPE = { 'content-type': 'application/scim+json; charset=utf-8' };

export function makeScim({ auth, address, from, log }: Options) {
  const { directory } = auth;
  const turns = new Turns(FAIR);
  const app = new Hono<Env>();
  const base = `${address.replace(/\/+$/, '')}${SCIM}`;

  const refuse = (
    c: C,
    status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 501,
    detail: string,
    scimType?: string,
  ) => {
    if (status === 401) c.header('www-authenticate', 'Bearer realm="ChurnGrid"');
    const body = { schemas: [ERROR], status: String(status), ...(scimType ? { scimType } : {}), detail };
    return c.body(JSON.stringify(body), status, TYPE);
  };
  app.onError((error, c) => {
    if (error instanceof ScimFault) return refuse(c, error.status, error.message, error.scimType);
    if (c.req.raw.signal.aborted) return c.body(null, 400);
    // The kind only. A message may hold somebody's address (SEC-12)
    log?.({ event: 'request-failed', route: `${c.req.method} ${SCIM}`, error: error.name });
    return refuse(c, 500, 'It was our fault, and nothing was changed. Try again in a minute.');
  });

  app.use(async (c, next) => {
    const [, token] = /^Bearer +(scim_[\w-]{43})$/i.exec(c.req.header('authorization') ?? '') ?? [];
    const caller = token ? await directory.enter(token, from(c)) : undefined;
    if (!caller) return refuse(c, 401, 'The token is missing or wrong, or it was removed.');
    c.set('caller', caller);
    return next();
  });
  app.use(
    bodyLimit({
      maxSize: LARGEST,
      onError: (c) => refuse(c as unknown as C, 413, 'This is too much to send at once.'),
    }),
  );
  app.use(async (c, next) => {
    // All of it is here before the turn begins, or somebody who sends slowly would keep it
    await c.req.arrayBuffer();
    const done = await turns.take(c.get('caller').orgId);
    if (typeof done === 'number') {
      c.header('retry-after', String(done));
      return refuse(c, 429, 'That is too much at once. Try again a little later.');
    }
    try {
      return await next();
    } finally {
      done();
    }
  });

  /** Only the attributes that were asked for, or all without some (RFC 7644, 3.9). The ID is always there. */
  const asked = (c: C) => {
    const names = (query: string) => {
      const all = (c.req.query(query) ?? '').split(',').map((n) => attributeName(n.trim()));
      if (all.length > MOST_NAMES) throw new ScimFault(400, `“${query}” has too many names.`, 'invalidValue');
      return all.filter(Boolean);
    };
    const [only, not] = [names('attributes'), names('excludedAttributes')];
    const wants = (name: string) =>
      !not.includes(name) && (!only.length || only.some((n) => n === name || n.startsWith(`${name}.`)));
    return { only, not, wants };
  };
  const chosen = (c: C, whole: Json): Json => {
    const { only, not, wants } = asked(c);
    const pick = (value: unknown, name: string): unknown => {
      const inside = only.filter((n) => n.startsWith(`${name}.`));
      if (Array.isArray(value)) return value.map((one) => pick(one, name));
      if (typeof value !== 'object' || value === null) return value;
      const parts = Object.entries(value)
        .filter(([key]) => !inside.length || only.includes(name) || inside.includes(`${name}.${key.toLowerCase()}`))
        .filter(([key]) => !not.includes(`${name}.${key.toLowerCase()}`));
      return Object.fromEntries(parts);
    };
    const kept = Object.entries(whole).flatMap(([key, value]) => {
      const name = key.toLowerCase();
      if (name === 'id' || name === 'schemas') return [[key, value]];
      return wants(name) ? [[key, pick(value, name)]] : [];
    });
    return Object.fromEntries(kept);
  };
  const send = (c: C, one: Json, status: 200 | 201 = 200) => {
    const { location } = one.meta as { location: string };
    return c.body(JSON.stringify(chosen(c, one)), status, { ...TYPE, ...(status === 201 ? { location } : {}) });
  };
  const list = (c: C, found: Json[], total = found.length, startIndex = 1) => {
    const answer = { schemas: [LIST], totalResults: total, startIndex, itemsPerPage: found.length };
    return c.body(JSON.stringify({ ...answer, Resources: found.map((one) => chosen(c, one)) }), 200, TYPE);
  };
  const page = (c: C): Page => {
    const number = (name: string, usual: number) => {
      const given = c.req.query(name) ?? String(usual);
      if (!/^-?\d{1,9}$/.test(given)) throw new ScimFault(400, `“${name}” has to be a whole number.`, 'invalidValue');
      return Number(given);
    };
    // Less than is allowed is read as the least that is (RFC 7644, 3.4.2.4)
    const count = Math.min(MOST_AT_ONCE, Math.max(0, number('count', 100)));
    const start = Math.max(1, number('startIndex', 1));
    return { filter: c.req.query('filter'), start, count, bare: !asked(c).wants('members') };
  };
  const read = (c: C): Promise<unknown> =>
    c.req.json().catch(() => {
      throw new ScimFault(400, 'The request is not JSON.', 'invalidSyntax');
    });

  // ---- What this server can do

  const about = (location: string, one: Json, resourceType: string) => ({
    ...one,
    meta: { resourceType, location: `${base}/${location}` },
  });
  app.get('/ServiceProviderConfig', (c) =>
    send(c, about('ServiceProviderConfig', SERVICE_PROVIDER, 'ServiceProviderConfig')),
  );
  for (const [path, all, type] of [
    ['ResourceTypes', RESOURCE_TYPES, 'ResourceType'],
    ['Schemas', SCHEMAS, 'Schema'],
  ] as const) {
    app.get(`/${path}`, (c) => {
      // As the RFC asks for (4). A client would otherwise think that its filter had worked
      if (c.req.query('filter') !== undefined) return refuse(c, 403, 'These cannot be filtered.');
      return list(
        c,
        all.map((one) => about(`${path}/${one.id}`, one, type)),
      );
    });
    app.get(`/${path}/:id`, (c) => {
      const one = all.find((a) => a.id === c.req.param('id'));
      return one ? send(c, about(`${path}/${one.id}`, one, type)) : refuse(c, 404, 'There is nothing with this ID.');
    });
  }

  // ---- People and groups

  const meta = (resourceType: 'User' | 'Group', one: FoundUser | FoundGroup) => ({
    resourceType,
    created: one.createdAt.toISOString(),
    lastModified: one.changedAt.toISOString(),
    location: `${base}/${resourceType}s/${one.id}`,
  });
  const asUser = (u: FoundUser): Json => {
    const { displayName = u.name, ...name } = u.names;
    return {
      schemas: [USER],
      id: u.id,
      externalId: u.externalId,
      userName: u.userName,
      displayName,
      name: Object.keys(name).length ? name : undefined,
      active: u.active,
      emails: [{ value: u.userName, type: 'work', primary: true }],
      groups: u.groups.map((g) => ({ value: g.id, display: g.name, type: 'direct', $ref: `${base}/Groups/${g.id}` })),
      meta: meta('User', u),
    };
  };
  const asGroup = (g: FoundGroup): Json => ({
    schemas: [GROUP],
    id: g.id,
    externalId: g.externalId,
    displayName: g.displayName,
    members: g.people.map((p) => ({ value: p.id, display: p.name, type: 'User', $ref: `${base}/Users/${p.id}` })),
    meta: meta('Group', g),
  });
  const offer = <T>(path: '/Users' | '/Groups', kind: Resources<T>, write: (one: T) => Json) => {
    const id = (c: C) => {
      const given = c.req.param('id') ?? '';
      if (/^\w{1,60}$/.test(given)) return given;
      throw new ScimFault(404, 'There is nothing with this ID.');
    };
    app.get(path, async (c) => {
      const asked = page(c);
      const { total, found } = await kind.list(c.get('caller'), asked);
      return list(c, found.map(write), total, asked.start);
    });
    app.post(path, async (c) => send(c, write(await kind.add(c.get('caller'), await read(c))), 201));
    app.get(`${path}/:id`, async (c) => send(c, write(await kind.one(c.get('caller'), id(c)))));
    app.put(`${path}/:id`, async (c) => send(c, write(await kind.replace(c.get('caller'), id(c), await read(c)))));
    app.patch(`${path}/:id`, async (c) => send(c, write(await kind.patch(c.get('caller'), id(c), await read(c)))));
    app.delete(`${path}/:id`, async (c) => {
      await kind.remove(c.get('caller'), id(c));
      return c.body(null, 204);
    });
  };
  offer('/Users', directory.users, asUser);
  offer('/Groups', directory.groups, asGroup);

  for (const path of ['/Me', '/Bulk', '/.search', '/Users/.search', '/Groups/.search'])
    app.all(path, (c) => refuse(c, 501, 'This server does not offer that.'));
  app.all('*', (c) => refuse(c, 404, 'There is nothing at this address.'));
  return app;
}
