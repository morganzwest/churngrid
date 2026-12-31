/**
 * What RFC 7643 and 7644 ask of a SCIM server, one request at a time as a directory sends them. No public suite can run
 * here without an account somewhere else, so these are checks of our own. The numbers are sections of RFC 7644.
 */
import { randomBytes } from 'node:crypto';
import { Actions } from '@churngrid/actions';
import { Auth, type Mail, type Place } from '@churngrid/auth';
import { codeAt, stepAt } from '@churngrid/auth/totp';
import { Digests } from '@churngrid/digest';
import type { Inside, Outside } from '@churngrid/egress';
import { Enrich } from '@churngrid/enrich';
import { Health } from '@churngrid/health';
import { Evaluations, HubSpot } from '@churngrid/hubspot';
import { Keys } from '@churngrid/keys';
import { Maps, Records } from '@churngrid/maps';
import { GoingLive, History, Models } from '@churngrid/models';
import { Notifications } from '@churngrid/notifications';
import { Privacy } from '@churngrid/privacy';
import { Recipes } from '@churngrid/recipes';
import { Reports } from '@churngrid/reports';
import { Batches, Comparing, Lists, Scores, SingleScores } from '@churngrid/scores';
import { Questions } from '@churngrid/settings';
import { Approvals, Connections, Copies, Sources, Uploads } from '@churngrid/sources';
import type { Store } from '@churngrid/storage';
import { QUICK, startDatabase, type TestDatabase } from '@churngrid/testing';
import type { TokenMaker } from '@churngrid/tokens';
import { LocalKey, Vault } from '@churngrid/vault';
import { Watching } from '@churngrid/watching';
import { Webhooks } from '@churngrid/webhooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeApi } from '../src/app.ts';
import { Installation } from '../src/installation.ts';

const HOME = 'https://churngrid.example';
const DOMAIN = 'harbour.example';
const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';

let t: TestDatabase;
let app: ReturnType<typeof makeApi>;
let place: Place;
let auth: Auth;
let token = '';
const log: object[] = [];
beforeAll(async () => {
  t = await startDatabase();
  let record = '';
  const vault = new Vault(new LocalKey(randomBytes(32)));
  auth = new Auth({
    db: t.db,
    vault,
    outside: { texts: async () => [record], send: async () => Promise.reject(new Error('Nothing is outside here')) },
    address: HOME,
    breached: async () => false,
    evenMs: 0,
    passwordCost: QUICK,
  });
  const parts = { db: t.db, store: {} as Store, vault };
  const never = async () => false;
  const copies = new Copies(parts.store);
  const toHubSpot = { ...parts, outside: {} as Outside, address: HOME };
  const hubspot = new HubSpot(toHubSpot);
  const services = {
    approvals: new Approvals({ ...parts, outside: {} as Outside, address: 'http://localhost', apps: {} }),
    connections: new Connections(parts),
    uploads: new Uploads(parts),
    sources: new Sources(parts, copies),
    maps: new Maps(parts, copies, async () => {}),
    questions: new Questions(parts),
    recipes: new Recipes({ ...parts, outside: {} as Outside }),
    keys: new Keys(t.db),
    webhooks: new Webhooks({ ...parts, outside: {} as Outside }),
    enrich: new Enrich({ ...parts, outside: {} as Outside }),
    hubspot,
    evaluations: new Evaluations(
      toHubSpot,
      hubspot,
      async () => ({ problem: 'Nothing is scored here.' }),
      async () => false,
    ),
    models: new Models(parts),
    goingLive: new GoingLive(parts, async () => {}),
    history: new History(parts.db),
    comparing: new Comparing(parts),
    scores: new Scores(parts, copies),
    lists: new Lists(parts),
    records: new Records(parts, async () => {}),
    health: new Health(parts, copies),
    digests: new Digests({ ...parts, address: HOME, people: (tenant) => auth.everyone(tenant), mail: true }),
    notifications: new Notifications(parts),
    batches: new Batches(parts, copies),
    privacy: new Privacy(parts),
    reports: new Reports({ ...parts, people: (tenant) => auth.everyone(tenant) }),
    single: new SingleScores({ ...parts, engine: {} as Inside, tokens: {} as TokenMaker }, copies),
    actions: new Actions(parts),
    watching: new Watching(parts),
    installation: new Installation({
      db: t.db,
      release: 'v1.4.0',
      mail: true,
      ask: { storage: never, engine: never, reader: never, guard: never },
    }),
  };
  app = makeApi({ auth, ...services, address: HOME, log: (entry) => log.push(entry) });
  const from = { address: '203.0.113.7' };
  const form = { organisation: 'Harbour IT Support', name: 'Marta Ellis', email: `marta@${DOMAIN}` };
  await auth.signUp({ ...form, password: 'otter candle bridge 42' }, from);
  const box: Mail[] = [];
  await auth.sendWaiting(async (mail) => void box.push(mail));
  await auth.confirm(box[0]?.text.match(/#(\S+)/)?.[1] ?? '', from);
  const { session } = await auth.signIn({ email: form.email, password: 'otter candle bridge 42' }, from);
  const { key } = await auth.second.begin(session, from);
  const done = await auth.second.confirm(session, codeAt(key, stepAt(new Date())), from);
  const [org] = await auth.organisations.list(done.session, from);
  const found = await auth.organisations.enter(done.session, org?.id ?? '', from);
  if (!found) throw new Error('Not in the organisation');
  place = found;
  await auth.signOn.addDomain(place, DOMAIN);
  record = (await auth.signOn.read(place)).domains[0]?.record ?? '';
  await auth.signOn.checkDomain(place, DOMAIN);
  token = (await auth.directory.addToken(place)).token;
});
afterAll(() => t?.stop());
beforeEach(() => {
  log.length = 0;
});

const ask = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const answer = await app.request(`/scim/v2${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json', ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const text = await answer.text();
  // biome-ignore lint/suspicious/noExplicitAny: a test looks inside an answer
  return { status: answer.status, headers: answer.headers, body: (text ? JSON.parse(text) : undefined) as any };
};
let n = 0;
const someone = (more: object = {}) => ({
  schemas: [USER],
  userName: `person${++n}@${DOMAIN}`,
  externalId: `ext-${n}`,
  name: { givenName: 'Robin', familyName: 'Hale' },
  displayName: 'Robin Hale',
  active: true,
  ...more,
});
const add = async (more: object = {}) => (await ask('POST', '/Users', someone(more))).body;
const addGroup = async (more: object = {}) =>
  (await ask('POST', '/Groups', { schemas: [GROUP], displayName: `Group ${++n}`, ...more })).body;
const patch = (...Operations: object[]) => ({ schemas: [PATCH], Operations });
const refused = (answer: Awaited<ReturnType<typeof ask>>, status: number, scimType?: string) => {
  expect(answer.status).toBe(status);
  // 3.12: the status is text, and the schema says that it is an error
  expect(answer.body).toEqual({
    schemas: [ERROR],
    status: String(status),
    ...(scimType ? { scimType } : {}),
    detail: expect.stringMatching(/\.$/),
  });
};

describe('a request', () => {
  it('needs a token, and nothing else of who asks counts (2)', async () => {
    for (const authorization of ['', 'Bearer', 'Bearer x', `Basic ${token}`, `Bearer scim_${'x'.repeat(43)}`, token]) {
      const answer = await ask('GET', '/Users', undefined, { authorization });
      refused(answer, 401);
      expect(answer.headers.get('www-authenticate')).toMatch(/^Bearer/);
    }
    expect((await ask('GET', '/Users', undefined, { authorization: `bearer ${token}` })).status).toBe(200);
    // It opens nothing of the API that people use
    const other = await app.request('/api/me', { headers: { authorization: `Bearer ${token}` } });
    expect(other.status).toBe(401);
  });
  it('is answered as SCIM, and kept nowhere (3.1)', async () => {
    const { headers } = await ask('GET', '/Users');
    expect(headers.get('content-type')).toMatch(/^application\/scim\+json/);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect((await ask('POST', '/Users', someone(), { 'content-type': 'application/json' })).status).toBe(201);
  });
  it('that is not understood says so, and is never our fault (3.12)', async () => {
    refused(await ask('POST', '/Users', '{"schemas":'), 400, 'invalidSyntax');
    refused(await ask('POST', '/Users', { userName: 'x' }), 400, 'invalidSyntax');
    refused(await ask('GET', '/Nothing'), 404);
    refused(await ask('GET', '/Users?startIndex=one'), 400, 'invalidValue');
    refused(await ask('POST', '/Users', `"${'x'.repeat(1024 * 1024 + 1)}"`), 413);
    // Without a word about how long it is
    const pieces = new ReadableStream({
      pull: (to) => to.enqueue(new TextEncoder().encode('x'.repeat(100_000))),
    });
    const endless = await app.request('/scim/v2/Users', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: pieces,
      duplex: 'half',
    } as RequestInit);
    expect(endless.status).toBe(413);
    // What no database can keep
    for (const id of ['%00', 'usr_%0A', '%F0%9F%98%80', 'x'.repeat(61)]) refused(await ask('GET', `/Users/${id}`), 404);
    for (const value of ['\\u0000', '\\ud800'])
      refused(await ask('GET', `/Users?filter=${encodeURIComponent(`userName eq "${value}"`)}`), 400, 'invalidFilter');
    refused(await ask('POST', '/Users', someone({ displayName: 'Robin \ud800' })), 400, 'invalidValue');
    refused(await ask('GET', `/Users?attributes=${'a,'.repeat(50)}`), 400, 'invalidValue');
    // What is optional and not offered (3.4.3, 3.7, 3.11)
    for (const path of ['/Bulk', '/Me', '/.search', '/Users/.search']) refused(await ask('POST', path, {}), 501);
    expect(log).toEqual([]);
  });
});

describe('many requests', () => {
  it('at once are answered in turn, and too many are told to wait (3.12)', async () => {
    const all = await Promise.all(Array.from({ length: 60 }, () => ask('GET', '/Users?count=1')));
    const late = all.filter((a) => a.status !== 200);
    expect(all.length - late.length).toBeGreaterThanOrEqual(22);
    expect(late.length).toBeGreaterThan(0);
    for (const one of late) {
      refused(one, 429);
      expect(one.headers.get('retry-after')).toBe('1');
    }
    expect((await ask('GET', '/Users?count=1')).status).toBe(200);
  });
});

describe('what the server says about itself (4)', () => {
  it('names what it can do, truly', async () => {
    const { status, body } = await ask('GET', '/ServiceProviderConfig');
    expect(status).toBe(200);
    expect(body.schemas).toEqual(['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig']);
    const { patch, bulk, filter, changePassword, sort, etag, authenticationSchemes, meta } = body;
    expect({ patch, bulk, filter, changePassword, sort, etag }).toEqual({
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
    });
    expect(authenticationSchemes).toMatchObject([{ type: 'oauthbearertoken' }]);
    expect(meta.location).toBe(`${HOME}/scim/v2/ServiceProviderConfig`);
  });
  it('lists its kinds of things and their attributes, each at its own address', async () => {
    for (const [path, ids] of [
      ['/ResourceTypes', ['User', 'Group']],
      ['/Schemas', [USER, GROUP]],
    ] as const) {
      const { body } = await ask('GET', path);
      expect(body).toMatchObject({ schemas: [LIST], totalResults: 2, itemsPerPage: 2, startIndex: 1 });
      expect(body.Resources.map((r: { id: string }) => r.id)).toEqual(ids);
      for (const one of body.Resources) {
        expect(one.meta.location).toBe(`${HOME}/scim/v2${path}/${one.id}`);
        expect((await ask('GET', `${path}/${one.id}`)).body).toEqual(one);
      }
      refused(await ask('GET', `${path}/Nothing`), 404);
      refused(await ask('GET', `${path}?filter=${encodeURIComponent('id eq "User"')}`), 403);
    }
  });
  it('describes every attribute that it gives, and no other', async () => {
    type Attribute = { name: string; subAttributes?: Attribute[] };
    const user = await add();
    await addGroup({ externalId: 'g', members: [{ value: user.id }] });
    const kinds = {
      [USER]: (await ask('GET', `/Users/${user.id}`)).body,
      [GROUP]: await addGroup({ members: [{ value: user.id }], externalId: 'h' }),
    };
    for (const [schema, whole] of Object.entries(kinds)) {
      const { attributes } = (await ask('GET', `/Schemas/${schema}`)).body as { attributes: Attribute[] };
      const { schemas: _, id: __, meta: ___, ...given } = whole;
      expect(Object.keys(given).sort()).toEqual(attributes.map((a) => a.name).sort());
      for (const { name, subAttributes } of attributes) {
        if (!subAttributes) continue;
        const one = Array.isArray(given[name]) ? given[name][0] : given[name];
        const known = subAttributes.map((a) => a.name);
        for (const key of Object.keys(one)) expect(known, `${name}.${key}`).toContain(key);
      }
    }
  });
});

describe('a person', () => {
  it('is made, with an ID and an address (3.3)', async () => {
    const given = someone();
    const { status, headers, body } = await ask('POST', '/Users', given);
    expect(status).toBe(201);
    expect(headers.get('location')).toBe(body.meta.location);
    expect(body).toMatchObject(given);
    expect(body.meta).toMatchObject({ resourceType: 'User', location: `${HOME}/scim/v2/Users/${body.id}` });
    expect(Date.parse(body.meta.created)).toBeLessThanOrEqual(Date.parse(body.meta.lastModified));
    expect((await ask('GET', `/Users/${body.id}`)).body).toEqual(body);
    // 3.3.1: a second one of the same name, whatever its capitals
    refused(await ask('POST', '/Users', { ...given, userName: given.userName.toUpperCase() }), 409, 'uniqueness');
  });
  it('gets back exactly what was sent, and no password (3.3)', async () => {
    const body = await add({ password: 'made up', title: 'Engineer', emails: [{ value: 'x@y.example' }], id: 'mine' });
    expect(body.id).toMatch(/^usr_/);
    expect(JSON.stringify(body)).not.toMatch(/made up|Engineer|y\.example/);
  });
  it('is replaced as a whole (3.5.1)', async () => {
    const { id, userName } = await add();
    const { status, body } = await ask('PUT', `/Users/${id}`, { schemas: [USER], userName, displayName: 'Rob Hale' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ id, userName, displayName: 'Rob Hale', active: true });
    expect(body.name).toBeUndefined();
    expect(body.externalId).toBeUndefined();
    refused(await ask('PUT', '/Users/usr_x', someone()), 404);
    refused(await ask('PUT', `/Users/${id}`, { schemas: [USER] }), 400, 'invalidValue');
  });
  it('is changed in part (3.5.2)', async () => {
    const { id } = await add();
    const { status, body } = await ask(
      'PATCH',
      `/Users/${id}`,
      patch(
        { op: 'replace', path: 'name.familyName', value: 'Hales' },
        { op: 'add', path: `${USER}:externalId`, value: 'new' },
        { op: 'replace', value: { active: false } },
      ),
    );
    expect(status).toBe(200);
    expect(body).toMatchObject({ externalId: 'new', active: false, name: { givenName: 'Robin', familyName: 'Hales' } });
    // All or nothing
    const half = patch({ op: 'replace', path: 'active', value: true }, { op: 'replace', path: 'id', value: 'x' });
    refused(await ask('PATCH', `/Users/${id}`, half), 400, 'mutability');
    expect((await ask('GET', `/Users/${id}`)).body.active).toBe(false);
    refused(await ask('PATCH', '/Users/usr_x', patch({ op: 'replace', path: 'active', value: true })), 404);
    refused(await ask('PATCH', `/Users/${id}`, patch({ op: 'remove' })), 400, 'noTarget');
  });
  it('is removed, and then is not there (3.6)', async () => {
    const { id, userName } = await add();
    const gone = await ask('DELETE', `/Users/${id}`);
    expect([gone.status, gone.body]).toEqual([204, undefined]);
    for (const method of ['GET', 'DELETE']) refused(await ask(method, `/Users/${id}`), 404);
    const { body } = await ask('GET', `/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}`);
    expect(body).toEqual({ schemas: [LIST], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] });
  });
  it('who is an Owner is not changed (FR-26)', async () => {
    const { body } = await ask('GET', `/Users?filter=${encodeURIComponent(`userName eq "marta@${DOMAIN}"`)}`);
    const { id } = body.Resources[0];
    refused(await ask('DELETE', `/Users/${id}`), 403);
    refused(await ask('PATCH', `/Users/${id}`, patch({ op: 'replace', path: 'active', value: false })), 403);
    refused(await ask('PUT', `/Users/${id}`, someone({ userName: `marta@${DOMAIN}`, active: false })), 403);
  });
});

describe('a list', () => {
  const search = (query: Record<string, string>, kind = 'Users') =>
    ask('GET', `/${kind}?${new URLSearchParams(query)}`);
  it('is filtered (3.4.2.2)', async () => {
    const one = await add();
    for (const filter of [`userName eq "${one.userName}"`, `externalId eq "${one.externalId}"`, `id eq "${one.id}"`]) {
      const { body } = await search({ filter });
      expect(body, filter).toMatchObject({ totalResults: 1, itemsPerPage: 1, Resources: [{ id: one.id }] });
    }
    for (const filter of ['userName', 'userName co "a"', 'shoeSize eq "7"', "userName eq 'a'", ''])
      refused(await search({ filter }), 400, 'invalidFilter');
  });
  it('comes in pages that start at 1 and hold everybody once (3.4.2.4)', async () => {
    for (let i = 0; i < 3; i++) await add();
    const all = (await search({ count: '200' })).body;
    expect(all.itemsPerPage).toBe(all.totalResults);
    const ids: string[] = [];
    for (let start = 1; start <= all.totalResults; start += 2) {
      const { body } = await search({ startIndex: String(start), count: '2' });
      expect(body).toMatchObject({ startIndex: start, totalResults: all.totalResults });
      expect(body.itemsPerPage).toBe(body.Resources.length);
      ids.push(...body.Resources.map((r: { id: string }) => r.id));
    }
    expect(ids).toEqual(all.Resources.map((r: { id: string }) => r.id));
    expect((await search({ startIndex: '0', count: '1' })).body.startIndex).toBe(1);
    expect((await search({ startIndex: '-5', count: '1' })).body.startIndex).toBe(1);
    expect((await search({ count: '0' })).body).toMatchObject({ totalResults: all.totalResults, Resources: [] });
    expect((await search({ count: '-1' })).body.Resources).toEqual([]);
    expect((await search({ count: '100000' })).status).toBe(200);
  });
  it('gives only the attributes that are asked for, and always the ID (3.9)', async () => {
    const one = await add();
    const get = async (query: string) => (await ask('GET', `/Users/${one.id}?${query}`)).body;
    expect(Object.keys(await get('attributes=userName')).sort()).toEqual(['id', 'schemas', 'userName']);
    expect(await get('attributes=name.givenName,ACTIVE')).toEqual({
      schemas: [USER],
      id: one.id,
      name: { givenName: 'Robin' },
      active: true,
    });
    expect(Object.keys(await get(`attributes=${USER}:displayName`))).toContain('displayName');
    const { name, emails, ...rest } = one;
    expect(await get('excludedAttributes=name,emails,id')).toEqual(rest);
    expect((await get('excludedAttributes=name.givenName')).name).toEqual({ familyName: 'Hale' });
    expect((await ask('GET', `/Users/${rest.id}?excludedAttributes=meta`)).body.meta).toBeUndefined();
    const { body } = await search({ filter: `id eq "${one.id}"`, attributes: 'userName' });
    expect(body.Resources).toEqual([{ schemas: [USER], id: one.id, userName: one.userName }]);
  });
});

describe('a group', () => {
  it('is made, filled, changed and removed', async () => {
    const [a, b] = [await add(), await add()];
    const name = `Data team ${++n}`;
    const made = await ask('POST', '/Groups', { schemas: [GROUP], displayName: name, members: [{ value: a.id }] });
    expect(made.status).toBe(201);
    const { id } = made.body;
    expect(made.headers.get('location')).toBe(`${HOME}/scim/v2/Groups/${id}`);
    expect(made.body.members).toEqual([
      { value: a.id, display: 'Robin Hale', type: 'User', $ref: `${HOME}/scim/v2/Users/${a.id}` },
    ]);
    refused(await ask('POST', '/Groups', { schemas: [GROUP], displayName: name }), 409, 'uniqueness');
    const added = await ask('PATCH', `/Groups/${id}`, patch({ op: 'add', path: 'members', value: [{ value: b.id }] }));
    expect(added.body.members).toHaveLength(2);
    expect((await ask('GET', `/Users/${b.id}`)).body.groups).toEqual([
      { value: id, display: name, type: 'direct', $ref: `${HOME}/scim/v2/Groups/${id}` },
    ]);
    const without = `/Groups/${id}?excludedAttributes=members`;
    const removed = await ask('PATCH', without, patch({ op: 'remove', path: `members[value eq "${a.id}"]` }));
    expect(removed.body.members).toBeUndefined();
    const whole = await ask('PUT', `/Groups/${id}`, { schemas: [GROUP], displayName: `${name} 2`, members: [] });
    expect(whole.body).toMatchObject({ displayName: `${name} 2`, members: [] });
    refused(
      await ask('PATCH', `/Groups/${id}`, patch({ op: 'add', path: 'members', value: [{ value: 'usr_x' }] })),
      400,
      'invalidValue',
    );
    expect((await ask('DELETE', `/Groups/${id}`)).status).toBe(204);
    refused(await ask('GET', `/Groups/${id}`), 404);
  });
  it('is found by its name', async () => {
    const one = await addGroup();
    const query = new URLSearchParams({ filter: `displayName eq "${one.displayName}"`, excludedAttributes: 'members' });
    const { body } = await ask('GET', `/Groups?${query}`);
    expect(body).toMatchObject({ totalResults: 1, Resources: [{ id: one.id }] });
    expect(body.Resources[0].members).toBeUndefined();
  });
});

describe('as Entra ID and Okta do it, from their guides', () => {
  it('finds nobody, adds them, puts them in a group, and suspends them', async () => {
    const userName = `ines${++n}@${DOMAIN}`;
    const filter = `/Users?${new URLSearchParams({ filter: `userName eq "${userName}"` })}`;
    expect((await ask('GET', filter)).body.totalResults).toBe(0);
    const { body } = await ask('POST', '/Users', {
      schemas: [USER, 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'],
      externalId: 'ines.porter',
      userName,
      active: true,
      displayName: 'Ines Porter',
      emails: [{ primary: true, type: 'work', value: userName }],
      meta: { resourceType: 'User' },
      name: { formatted: 'Ines Porter', familyName: 'Porter', givenName: 'Ines' },
      roles: [],
      locale: 'en-GB',
      'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': { department: 'Service' },
    });
    expect((await ask('GET', filter)).body.Resources).toEqual([body]);
    const group = await addGroup({ externalId: 'e-group' });
    await auth.directory.setGroupRole(place, group.id, 'analyst');
    const into = patch({ op: 'Add', path: 'members', value: [{ $ref: null, value: body.id }] });
    expect((await ask('PATCH', `/Groups/${group.id}`, into)).status).toBe(200);
    const role = async () => (await auth.organisations.team(place)).members.find((m) => m.id === body.id);
    expect(await role()).toMatchObject({ role: 'analyst', status: 'active', name: 'Ines Porter' });
    const off = patch({ op: 'Replace', path: 'active', value: 'False' });
    expect((await ask('PATCH', `/Users/${body.id}`, off)).body.active).toBe(false);
    expect(await role()).toMatchObject({ status: 'suspended' });
    const out = patch({ op: 'Remove', path: 'members', value: [{ $ref: null, value: body.id }] });
    expect((await ask('PATCH', `/Groups/${group.id}`, out)).body.members).toEqual([]);
    expect(await role()).toMatchObject({ role: 'viewer' });
  });
});
