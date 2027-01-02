import { createHash, randomBytes } from 'node:crypto';
import { Actions } from '@churngrid/actions';
import { Auth, type Mail } from '@churngrid/auth';
import { codeAt, stepAt } from '@churngrid/auth/totp';
import { can, newId, ROLES } from '@churngrid/contract';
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
import { Worker } from '@churngrid/queue';
import { Recipes } from '@churngrid/recipes';
import { Reports } from '@churngrid/reports';
import { Batches, Comparing, Lists, Scores, SingleScores } from '@churngrid/scores';
import { Questions } from '@churngrid/settings';
import { Approvals, Connections, Copies, PIECE, Sources, Uploads } from '@churngrid/sources';
import type { Store } from '@churngrid/storage';
import { ACTOR, QUICK, SoftKey, StandInSaml, startDatabase, type TestDatabase } from '@churngrid/testing';
import type { TokenMaker } from '@churngrid/tokens';
import { LocalKey, type Purpose, Vault } from '@churngrid/vault';
import { Watching } from '@churngrid/watching';
import { Webhooks } from '@churngrid/webhooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeApi } from '../src/app.ts';
import { Installation } from '../src/installation.ts';
import { ROUTES, WHILE_CLOSED, WHILE_COMPARING } from '../src/organisations.ts';

const HOME = 'https://churngrid.example';
const PASSWORD = 'otter candle bridge 42';
const APP = { id: 'made-up-client-id', secret: 'made-up-client-secret' };
let t: TestDatabase;
let auth: Auth;
let app: ReturnType<typeof makeApi>;
const log: object[] = [];
/** The pieces of files that got as far as the service, which is tested with real storage by itself. */
const pieces: { org: string; person: string; upload: string; number: number; bytes: number }[] = [];
let hold: Promise<void> | undefined;
/** What the DNS says about any domain. */
let record = '';
class Counted extends Uploads {
  override async piece(tenant: Parameters<Uploads['piece']>[0], upload: string, number: number, bytes: Uint8Array) {
    await hold;
    pieces.push({ org: tenant.orgId, person: tenant.actor.id, upload, number, bytes: bytes.length });
  }
}
/** Kept outside the database, as in every installation. */
const vault = new Vault(new LocalKey(randomBytes(32)));
const yes = async () => true;
/** Nothing here gets as far as a file. */
const services = () => {
  const parts = { db: t.db, store: {} as Store, vault };
  const copies = new Copies(parts.store);
  const toHubSpot = { ...parts, outside: {} as Outside, address: HOME, app: APP };
  const hubspot = new HubSpot(toHubSpot);
  return {
    approvals: new Approvals({ ...parts, outside: {} as Outside, address: 'http://localhost', apps: {} }),
    connections: new Connections(parts),
    keys: new Keys(t.db),
    uploads: new Counted(parts),
    sources: new Sources(parts, copies),
    maps: new Maps(parts, copies, async () => {}),
    questions: new Questions(parts),
    recipes: new Recipes({ ...parts, outside: {} as Outside }),
    // Nothing here gets as far as the way out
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
      ask: { storage: yes, engine: yes, reader: yes, guard: yes },
    }),
  };
};
let n = 0;
beforeAll(async () => {
  t = await startDatabase();
  auth = new Auth({
    db: t.db,
    vault,
    outside: { texts: async () => [record], send: async () => Promise.reject(new Error('Nothing is outside here')) },
    address: HOME,
    breached: async () => false,
    evenMs: 0,
    passwordCost: QUICK,
  });
  app = makeApi({ auth, ...services(), address: HOME, log: (entry) => log.push(entry) });
});
afterAll(() => t?.stop());
beforeEach(() => {
  n++;
  log.length = 0;
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { origin: HOME, 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${n}`, ...headers },
  });
// What came back, read as whatever the test expects
// biome-ignore lint/suspicious/noExplicitAny: a test looks inside an answer
const json = (answer: Response): Promise<any> => answer.json();
const account = async () => {
  const email = `person${n}@harbour.example`;
  await post('/api/auth/sign-up', {
    organisation: 'Harbour IT Support',
    name: 'Marta Ellis',
    email,
    password: PASSWORD,
  });
  const box: Mail[] = [];
  await auth.sendWaiting(async (m) => void box.push(m));
  const link = box.find((m) => m.to === email)?.text.match(/#(\S+)/)?.[1];
  expect((await post('/api/auth/confirm', { link })).status).toBe(200);
  return email;
};
const cookies = (answer: Response) =>
  Object.fromEntries(answer.headers.getSetCookie().map((c) => (c.split(';')[0] ?? '').split('=') as [string, string]));
const codeNow = (key: string) => codeAt(key, stepAt(new Date()));
const signIn = async (email: string) => {
  const answer = await post('/api/auth/sign-in', { email, password: PASSWORD });
  return { answer, set: answer.headers.get('set-cookie') ?? '' };
};

describe('signing in', () => {
  it('counts only in the browser that signed in, and a copy of its cookie ends it (T-13)', async () => {
    const as = (agent: string) => ({ 'user-agent': `Mozilla/5.0 (${agent}` });
    const [here, elsewhere] = [as('Windows NT 10.0) Firefox/140.0'), as('X11; Linux x86_64) Chrome/140.0')];
    const email = await account();
    const cookie = async () =>
      (await post('/api/auth/sign-in', { email, password: PASSWORD }, here)).headers.get('set-cookie')?.split(';')[0] ??
      '';
    const me = async (headers: Record<string, string>) => (await app.request('/api/me', { headers })).status;
    const first = await cookie();
    expect(await me({ cookie: first, ...here })).toBe(200);
    // A newer version of the same browser is still the same one
    expect(await me({ cookie: first, ...as('Windows NT 10.0) Firefox/141.0') })).toBe(200);
    // A page asks for several things at once
    const copied = await Promise.all([1, 2, 3, 4].map(() => me({ cookie: first, ...elsewhere })));
    expect(copied).toEqual([401, 401, 401, 401]);
    expect(await me({ cookie: first, ...here })).toBe(401);
    const ended = await t.asAdmin(
      (admin) => admin`select text from churngrid.ledger_entries where type = 'session.ended'`,
    );
    expect(ended.filter((e) => e.text === 'Ended because another browser used it')).toHaveLength(1);
  });
  it('gives a cookie that scripts and other sites cannot use', async () => {
    const { answer, set } = await signIn(await account());
    expect(answer.status).toBe(200);
    expect(await json(answer)).toEqual({ next: 'second-step' });
    expect(set).toMatch(/^__Host-churngrid=[\w-]{43}; /);
    for (const part of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) expect(set).toContain(part);
    expect(set).not.toContain('Domain');
  });
  it('says who is signed in, and signs out only with the session’s own token', async () => {
    const email = await account();
    const cookie = (await signIn(email)).set.split(';')[0] ?? '';
    const me = await json(await app.request('/api/me', { headers: { cookie } }));
    expect(me).toMatchObject({ name: 'Marta Ellis', email, next: 'set-up', trustDays: 30 });
    expect((await post('/api/auth/sign-out', {}, { cookie })).status).toBe(403);
    expect((await post('/api/auth/sign-out', {}, { cookie, 'x-churngrid-token': 'x'.repeat(43) })).status).toBe(403);
    expect((await post('/api/auth/sign-out', {}, { cookie, 'x-churngrid-token': me.token })).status).toBe(200);
    expect((await app.request('/api/me', { headers: { cookie } })).status).toBe(401);
  });
  it('answers word for word the same for a wrong password and an unknown email', async () => {
    const email = await account();
    const answers = await Promise.all(
      [email, 'nobody@harbour.example'].map(async (address) => {
        const a = await post('/api/auth/sign-in', { email: address, password: 'wrong password 1' });
        return { status: a.status, headers: [...a.headers], body: await a.text() };
      }),
    );
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]?.status).toBe(401);
  });
  it('says how long to wait when it is locked', async () => {
    const wrong = { email: `locked${n}@harbour.example`, password: 'wrong password 1' };
    for (let i = 0; i < 4; i++) await post('/api/auth/sign-in', wrong);
    const answer = await post('/api/auth/sign-in', wrong);
    expect(answer.status).toBe(429);
    expect(Number(answer.headers.get('retry-after'))).toBeGreaterThan(800);
  });
});

describe('the second step', () => {
  const as = async (cookie: string) => {
    const me = await json(await app.request('/api/me', { headers: { cookie } }));
    return { cookie, 'x-churngrid-token': me.token };
  };
  const open = (cookie: string) => app.request('/api/organisations', { headers: { cookie } });

  it('stands between a password and everything else', async () => {
    const email = await account();
    const cookie = (await signIn(email)).set.split(';')[0] ?? '';
    expect((await open('')).status).toBe(401);
    expect((await open(cookie)).status).toBe(403);
    const headers = await as(cookie);
    // Neither part can be asked for without the session's own token
    for (const path of ['begin', 'confirm', '']) {
      const answer = await post(`/api/auth/second-step/${path}`.replace(/\/$/, ''), { code: '123456' }, { cookie });
      expect(answer.status).toBe(403);
    }
    const { key } = await json(await post('/api/auth/second-step/begin', {}, headers));
    const wrong = await post('/api/auth/second-step/confirm', { code: 'x' }, headers);
    expect(wrong.status).toBe(422);
    expect((await json(wrong)).errors[0].field).toBe('code');
    const done = await post('/api/auth/second-step/confirm', { code: codeNow(key) }, headers);
    expect(done.status).toBe(200);
    expect((await json(done)).recoveryCodes).toHaveLength(8);
    const full = `__Host-churngrid=${cookies(done)['__Host-churngrid']}`;
    expect(full).not.toBe(cookie);
    expect(await json(await open(full))).toMatchObject({
      organisations: [{ name: 'Harbour IT Support', role: 'owner' }],
    });
    // What was worth only a password is worth nothing now
    expect((await open(cookie)).status).toBe(401);
  });

  it('trusts a device only when asked, with a cookie of its own', async () => {
    const email = await account();
    const first = await as((await signIn(email)).set.split(';')[0] ?? '');
    const { key } = await json(await post('/api/auth/second-step/begin', {}, first));
    const { recoveryCodes } = await json(await post('/api/auth/second-step/confirm', { code: codeNow(key) }, first));
    const give = async (recovery: string, trust: boolean) =>
      post('/api/auth/second-step', { recovery, trust }, await as((await signIn(email)).set.split(';')[0] ?? ''));
    expect(Object.keys(cookies(await give(recoveryCodes[0], false)))).toEqual(['__Host-churngrid']);
    const trusted = await give(recoveryCodes[1], true);
    const set = trusted.headers.getSetCookie().find((c) => c.startsWith('__Host-churngrid-device='));
    for (const part of ['Max-Age=2592000', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) expect(set).toContain(part);
    const cookie = `__Host-churngrid-device=${cookies(trusted)['__Host-churngrid-device']}`;
    const again = await post('/api/auth/sign-in', { email, password: PASSWORD }, { cookie });
    expect(await json(again)).toEqual({ next: 'ready' });
  });
});

describe('your account', () => {
  const RISKY = ['/api/auth/second-step/begin', '/api/account/recovery-codes', '/api/account/passkeys/begin'];
  const CHANGES = [
    ...RISKY,
    '/api/auth/again',
    '/api/auth/again/passkey/begin',
    '/api/auth/again/passkey',
    '/api/auth/again/company/begin',
    '/api/account/passkeys',
    '/api/account/passkeys/remove',
    '/api/account/devices/remove',
    '/api/account/sessions/end',
  ];
  it('opens only with both steps done, and changes only with the token as well', async () => {
    const cookie = (await signIn(await account())).set.split(';')[0] ?? '';
    const me = await json(await app.request('/api/me', { headers: { cookie } }));
    expect((await app.request('/api/account', { headers: { cookie } })).status).toBe(403);
    for (const path of CHANGES) {
      expect((await post(path, {})).status, path).toBe(401);
      expect((await post(path, {}, { cookie })).status, path).toBe(403);
      // The first step alone may only set up the second
      if (path !== RISKY[0])
        expect((await post(path, {}, { cookie, 'x-churngrid-token': me.token })).status, path).toBe(403);
    }
  });
  it('asks again when ten minutes have passed, and then lets the change through', async () => {
    const email = await account();
    const cookie = (await signIn(email)).set.split(';')[0] ?? '';
    const me = await json(await app.request('/api/me', { headers: { cookie } }));
    const { key } = await json(
      await post('/api/auth/second-step/begin', {}, { cookie, 'x-churngrid-token': me.token }),
    );
    const done = await post(
      '/api/auth/second-step/confirm',
      { code: codeNow(key) },
      { cookie, 'x-churngrid-token': me.token },
    );
    const { recoveryCodes } = await json(done);
    const full = done.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const headers = {
      cookie: full,
      'x-churngrid-token': (await json(await app.request('/api/me', { headers: { cookie: full } }))).token,
    };
    await t.asAdmin((admin) => admin`update churngrid.sessions set proved_at = now() - interval '11 minutes'`);
    for (const path of RISKY) {
      const answer = await post(path, path.includes('passkeys') ? { name: 'Work laptop' } : {}, headers);
      expect(answer.status, path).toBe(403);
      expect((await json(answer)).type, path).toMatch(/confirm-it-is-you$/);
    }
    // Refused, but still signed in, so it is not a 401
    expect((await post('/api/auth/second-step', { code: '123456', trust: false }, headers)).status).toBe(403);
    expect((await post('/api/auth/again', { recovery: recoveryCodes[0] }, headers)).status).toBe(200);
    expect((await post('/api/account/recovery-codes', {}, headers)).status).toBe(200);
  });
  it('takes a passkey only from a browser that answers for our own address', async () => {
    const options = await json(await post('/api/auth/passkey/begin', {}));
    expect(options).toMatchObject({ rpId: 'churngrid.example', userVerification: 'required' });
    const key = new SoftKey(HOME);
    expect((await post('/api/auth/passkey', { answer: key.answer(options) })).status).toBe(401);
    for (const answer of [null, 'x', {}, { id: 'x', type: 'public-key', response: {} }])
      expect([401, 422]).toContain((await post('/api/auth/passkey', { answer })).status);
  });
});

/** Somebody signed in with both steps. */
const person = async () => {
  const cookie = (await signIn(await account())).set.split(';')[0] ?? '';
  const ask = async (c: string) => json(await app.request('/api/me', { headers: { cookie: c } }));
  const first = { cookie, 'x-churngrid-token': (await ask(cookie)).token };
  const { key } = await json(await post('/api/auth/second-step/begin', {}, first));
  const done = await post('/api/auth/second-step/confirm', { code: codeNow(key) }, first);
  const full = done.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  const headers = { cookie: full, 'x-churngrid-token': (await ask(full)).token };
  const { organisations } = await json(await app.request('/api/organisations', { headers }));
  const org = organisations[0].id as string;
  const { id } = await json(await post(`/api/organisations/${org}/workspaces`, { name: 'UK', about: '' }, headers));
  return { headers, org, workspace: id as string };
};
describe('every route in an organisation', () => {
  const call = (route: string, org: string, headers: Record<string, string>, body: object = {}, workspace = 'x') => {
    const [method, path] = route.split(' ');
    const url = `/api/organisations/${org}${path?.replace(':workspace', workspace)}`;
    return method === 'GET' ? app.request(url, { headers }) : post(url, body, headers);
  };

  /** That one runs the installation (FR-177). */
  const madeFirst = (org: string) =>
    t.asAdmin((admin) => admin`update churngrid.organisations set runs_installation = (id = ${org})`);

  const PIECES = 'PUT /workspaces/:workspace/uploads/:upload/pieces/:number';
  it('is in the list with the right permission, and there is no other', () => {
    const there = app.routes
      .filter((r) => r.path.startsWith('/api/organisations/') && r.method !== 'ALL')
      .map((r) => `${r.method} ${r.path.replace('/api/organisations/:org', '')}`);
    // The one that is not JSON is tested by itself, below
    expect([...new Set(there)].sort()).toEqual([...Object.keys(ROUTES), PIECES].sort());
    // Written out a second time on purpose. A route with the wrong permission has to be wrong in both places
    expect(Object.fromEntries(Object.entries(ROUTES).map(([route, { needs }]) => [route, needs]))).toEqual({
      'GET /team': 'read',
      'POST /leave': 'read',
      'POST /delete': 'destroy',
      'POST /delete/cancel': 'destroy',
      'POST /workspaces/:workspace/delete': 'destroy',
      'POST /workspaces/:workspace/delete/cancel': 'destroy',
      'POST /workspaces': 'workspace',
      'POST /invitations': 'team',
      'POST /invitations/again': 'team',
      'POST /invitations/withdraw': 'team',
      'POST /members/role': 'team',
      'POST /members/remove': 'team',
      'GET /emails': 'read',
      'GET /installation': 'installation',
      'GET /came-back': 'installation',
      'POST /came-back/apply': 'installation',
      'POST /came-back/decide': 'installation',
      'POST /emails': 'read',
      'GET /sign-on': 'team',
      'POST /sign-on/domains': 'team',
      'POST /sign-on/domains/check': 'team',
      'POST /sign-on/domains/remove': 'team',
      'POST /sign-on/provider': 'team',
      'POST /sign-on/test': 'team',
      'POST /sign-on/switch': 'team',
      'POST /sign-in-rules': 'team',
      'GET /directory': 'team',
      'POST /directory/tokens': 'team',
      'POST /directory/tokens/remove': 'team',
      'POST /directory/groups': 'team',
      'GET /audit': 'audit',
      'GET /audit/people': 'audit',
      'POST /audit/check': 'audit',
      'POST /audit/copy': 'audit',
      'GET /workspaces/:workspace/audit': 'audit',
      'GET /workspaces/:workspace/audit/people': 'audit',
      'POST /workspaces/:workspace/audit/check': 'audit',
      'POST /workspaces/:workspace/audit/copy': 'audit',
      'GET /workspaces/:workspace/notifications': 'read',
      'POST /workspaces/:workspace/notifications/read': 'read',
      'GET /workspaces/:workspace/keys': 'keys',
      'POST /workspaces/:workspace/keys': 'keys',
      'POST /workspaces/:workspace/keys/replace': 'keys',
      'POST /workspaces/:workspace/keys/revoke': 'keys',
      'GET /workspaces/:workspace/webhooks': 'keys',
      'GET /workspaces/:workspace/webhooks/calls/one': 'keys',
      'POST /workspaces/:workspace/webhooks': 'keys',
      'POST /workspaces/:workspace/webhooks/test': 'keys',
      'POST /workspaces/:workspace/webhooks/pause': 'keys',
      'POST /workspaces/:workspace/webhooks/resume': 'keys',
      'POST /workspaces/:workspace/webhooks/remove': 'keys',
      'GET /workspaces/:workspace/outside': 'read',
      'POST /workspaces/:workspace/outside/companies': 'keys',
      'POST /workspaces/:workspace/outside/companies/off': 'keys',
      'GET /workspaces/:workspace/hubspot': 'read',
      'POST /workspaces/:workspace/hubspot/connect': 'keys',
      'POST /workspaces/:workspace/hubspot/connected': 'keys',
      'POST /workspaces/:workspace/hubspot/disconnect': 'keys',
      'GET /workspaces/:workspace/hubspot/properties/one': 'keys',
      'POST /workspaces/:workspace/hubspot/save': 'keys',
      'POST /workspaces/:workspace/hubspot/maps': 'keys',
      'POST /workspaces/:workspace/hubspot/maps/remove': 'keys',
      'POST /workspaces/:workspace/outside/jev': 'keys',
      'POST /workspaces/:workspace/outside/jev/limit': 'keys',
      'POST /workspaces/:workspace/outside/jev/off': 'keys',
      'GET /workspaces/:workspace/connections': 'build',
      'POST /workspaces/:workspace/connections': 'build',
      'GET /workspaces/:workspace/connections/one': 'build',
      'POST /workspaces/:workspace/connections/link': 'build',
      'POST /workspaces/:workspace/connections/again': 'build',
      'POST /workspaces/:workspace/connections/approve': 'build',
      'POST /workspaces/:workspace/connections/approved': 'build',
      'POST /workspaces/:workspace/connections/drop': 'build',
      'POST /workspaces/:workspace/sources/sync': 'build',
      'POST /workspaces/:workspace/sources/schedule': 'build',
      'POST /workspaces/:workspace/sources/settle': 'build',
      'POST /workspaces/:workspace/sources/include': 'build',
      'POST /workspaces/:workspace/sources/partly': 'build',
      'POST /workspaces/:workspace/sources/reconnect': 'build',
      'GET /workspaces/:workspace/map': 'read',
      'POST /workspaces/:workspace/map/suggest': 'build',
      'POST /workspaces/:workspace/map/change': 'build',
      'POST /workspaces/:workspace/map/join': 'build',
      'POST /workspaces/:workspace/map/count': 'build',
      'POST /workspaces/:workspace/map/discard': 'build',
      'POST /workspaces/:workspace/map/save': 'build',
      'GET /workspaces/:workspace/map/versions': 'read',
      'GET /workspaces/:workspace/map/versions/one': 'read',
      'POST /workspaces/:workspace/map/restore': 'build',
      'GET /workspaces/:workspace/map/names/one': 'read',
      'GET /workspaces/:workspace/map/records': 'read',
      'POST /workspaces/:workspace/map/names': 'build',
      'POST /workspaces/:workspace/map/names/undo': 'build',
      'POST /workspaces/:workspace/map/names/same': 'build',
      'GET /workspaces/:workspace/questions': 'read',
      'POST /workspaces/:workspace/questions': 'config',
      'GET /workspaces/:workspace/questions/one': 'read',
      'POST /workspaces/:workspace/questions/change': 'config',
      'POST /workspaces/:workspace/questions/bands': 'config',
      'GET /workspaces/:workspace/questions/versions': 'read',
      'GET /workspaces/:workspace/questions/versions/one': 'read',
      'POST /workspaces/:workspace/questions/restore': 'config',
      'POST /workspaces/:workspace/questions/step': 'build',
      'POST /workspaces/:workspace/questions/finish': 'build',
      'GET /workspaces/:workspace/recipe': 'read',
      'POST /workspaces/:workspace/recipe/look': 'read',
      'POST /workspaces/:workspace/recipe/update': 'build',
      'POST /workspaces/:workspace/recipe/change': 'build',
      'POST /workspaces/:workspace/recipe/discard': 'build',
      'POST /workspaces/:workspace/recipe/save': 'build',
      'GET /workspaces/:workspace/recipe/versions': 'read',
      'GET /workspaces/:workspace/recipe/versions/one': 'read',
      'POST /workspaces/:workspace/recipe/restore': 'build',
      'POST /workspaces/:workspace/recipe/try': 'build',
      'GET /workspaces/:workspace/train': 'read',
      'POST /workspaces/:workspace/train/check': 'read',
      'POST /workspaces/:workspace/train/check-again': 'build',
      'POST /workspaces/:workspace/train/leave-out': 'build',
      'POST /workspaces/:workspace/train': 'build',
      'POST /workspaces/:workspace/train/cancel': 'build',
      'GET /workspaces/:workspace/training': 'read',
      'GET /workspaces/:workspace/versions/compare': 'read',
      'POST /workspaces/:workspace/versions/compare': 'build',
      'POST /workspaces/:workspace/versions/compare/stop': 'build',
      'GET /workspaces/:workspace/history': 'read',
      'GET /workspaces/:workspace/history/lineage': 'read',
      'GET /workspaces/:workspace/versions': 'read',
      'GET /workspaces/:workspace/versions/one': 'read',
      'POST /workspaces/:workspace/versions/live': 'promote',
      'POST /workspaces/:workspace/versions/approve': 'promote',
      'POST /workspaces/:workspace/versions/refuse': 'promote',
      'POST /workspaces/:workspace/versions/withdraw': 'promote',
      'POST /workspaces/:workspace/versions/approval': 'config',
      'GET /workspaces/:workspace/overview': 'read',
      'GET /workspaces/:workspace/clients': 'read',
      'GET /workspaces/:workspace/clients/one': 'read',
      'GET /workspaces/:workspace/clients/rows': 'read',
      'GET /workspaces/:workspace/health': 'read',
      'GET /workspaces/:workspace/health/list': 'read',
      'POST /workspaces/:workspace/health/copy': 'read',
      'GET /workspaces/:workspace/privacy': 'privacy',
      'POST /workspaces/:workspace/privacy/keep': 'config',
      'POST /workspaces/:workspace/privacy/look': 'privacy',
      'GET /workspaces/:workspace/privacy/request': 'privacy',
      'POST /workspaces/:workspace/privacy/choose': 'privacy',
      'GET /workspaces/:workspace/privacy/sent': 'privacy',
      'POST /workspaces/:workspace/privacy/discard': 'privacy',
      'POST /workspaces/:workspace/privacy/let-in': 'privacy',
      'POST /workspaces/:workspace/privacy/erase': 'privacy',
      'POST /workspaces/:workspace/privacy/again': 'privacy',
      'POST /workspaces/:workspace/privacy/close': 'privacy',
      'POST /workspaces/:workspace/privacy/download': 'privacy',
      'GET /workspaces/:workspace/reports': 'read',
      'GET /workspaces/:workspace/reports/one': 'read',
      'POST /workspaces/:workspace/reports/make': 'build',
      'POST /workspaces/:workspace/reports/stop': 'build',
      'POST /workspaces/:workspace/reports/settings': 'config',
      'POST /workspaces/:workspace/reports/people': 'config',
      'POST /workspaces/:workspace/reports/download': 'read',
      'GET /workspaces/:workspace/digest': 'read',
      'GET /workspaces/:workspace/digest/preview': 'read',
      'POST /workspaces/:workspace/digest': 'config',
      'POST /workspaces/:workspace/digest/people': 'config',
      'POST /workspaces/:workspace/digest/test': 'config',
      'GET /workspaces/:workspace/score': 'read',
      'GET /workspaces/:workspace/score/find': 'read',
      'POST /workspaces/:workspace/score': 'act',
      'POST /workspaces/:workspace/score/what-if': 'read',
      'GET /workspaces/:workspace/score/files': 'read',
      'GET /workspaces/:workspace/score/files/one': 'read',
      'POST /workspaces/:workspace/score/files': 'build',
      'POST /workspaces/:workspace/score/files/copy': 'read',
      'POST /workspaces/:workspace/score/files/remove': 'build',
      'GET /workspaces/:workspace/clients/timeline': 'read',
      'GET /workspaces/:workspace/runs': 'read',
      'GET /workspaces/:workspace/runs/one': 'read',
      'POST /workspaces/:workspace/runs': 'promote',
      'POST /workspaces/:workspace/runs/copy': 'read',
      'POST /workspaces/:workspace/runs/stop': 'promote',
      'GET /workspaces/:workspace/actions': 'read',
      'POST /workspaces/:workspace/actions': 'act',
      'POST /workspaces/:workspace/actions/change': 'act',
      'POST /workspaces/:workspace/actions/start': 'act',
      'POST /workspaces/:workspace/actions/finish': 'act',
      'POST /workspaces/:workspace/actions/reopen': 'act',
      'POST /workspaces/:workspace/actions/remove': 'act',
      'GET /workspaces/:workspace/forecast': 'read',
      'GET /workspaces/:workspace/impact': 'read',
      'GET /workspaces/:workspace/monitor': 'read',
      'POST /workspaces/:workspace/monitor/check': 'build',
      'POST /workspaces/:workspace/monitor/rules': 'config',
      'GET /workspaces/:workspace/sources': 'read',
      'GET /workspaces/:workspace/sources/one': 'read',
      'POST /workspaces/:workspace/sources': 'build',
      'POST /workspaces/:workspace/sources/replace': 'build',
      'POST /workspaces/:workspace/sources/rename': 'build',
      'POST /workspaces/:workspace/sources/remove': 'build',
      'POST /workspaces/:workspace/uploads': 'build',
      'GET /workspaces/:workspace/uploads/one': 'build',
      'POST /workspaces/:workspace/uploads/finish': 'build',
      'POST /workspaces/:workspace/uploads/look': 'build',
      'POST /workspaces/:workspace/uploads/drop': 'build',
    });
  });
  it('calls other systems for an organisation only so often', async () => {
    const { headers, org, workspace } = await person();
    const form = { code: 'made-up', state: 'made-up' };
    const back = () => call('POST /workspaces/:workspace/hubspot/connected', org, headers, form, workspace);
    // A new minute may begin on the way, and then it takes up to 20 more
    const answers = [];
    do answers.push(await back());
    while (answers.at(-1)?.status !== 429 && answers.length < 50);
    expect(answers.length).toBeGreaterThan(20);
    expect(answers.length).toBeLessThanOrEqual(41);
    expect(answers.at(-1)?.status).toBe(429);
    expect(Number(answers.at(-1)?.headers.get('retry-after'))).toBeGreaterThan(0);
  });
  it('answers HubSpot itself only when its signature fits, and never asks it to sign in', async () => {
    const send = (what: string, body: string, secret = APP.secret) => {
      const plain = createHash('sha256').update(`${secret}POST${HOME}/api/hubspot/${what}${body}`);
      const headers = { 'content-type': 'application/json', 'x-hubspot-signature': plain.digest('hex') };
      return app.request(`/api/hubspot/${what}`, { method: 'POST', body, headers });
    };
    const body = JSON.stringify({
      callbackId: 'ap-1',
      origin: { portalId: 4_000_000 },
      object: { objectId: 1, objectType: 'COMPANY' },
      inputFields: { question: 'gol_1' },
    });
    // Nobody is connected to this account, so its workflow carries on
    const answer = await send('evaluate', body);
    expect(answer.status).toBe(200);
    expect(await json(answer)).toEqual({ outputFields: { churngrid_risk: '', hs_execution_state: 'FAIL_CONTINUE' } });
    expect(await json(await send('questions', body))).toEqual({ options: [], searchable: false });
    for (const what of ['evaluate', 'questions']) expect((await send(what, body, 'another')).status).toBe(401);
    expect((await send('evaluate', '{')).status).toBe(422);
  });
  it('takes 200 requests a minute of one HubSpot account, and says in milliseconds when to come back', async () => {
    const send = (portalId: number) => {
      const body = JSON.stringify({ origin: { portalId } });
      const plain = createHash('sha256').update(`${APP.secret}POST${HOME}/api/hubspot/questions${body}`);
      const headers = { 'x-hubspot-signature': plain.digest('hex') };
      return app.request('/api/hubspot/questions', { method: 'POST', body, headers });
    };
    // A new minute may begin on the way, and then it takes up to 200 more
    const answers = [];
    do answers.push(await send(4_000_001));
    while (answers.at(-1)?.status === 200 && answers.length < 500);
    expect(answers.length).toBeGreaterThan(200);
    expect(answers.at(-1)?.status).toBe(429);
    expect(Number(answers.at(-1)?.headers.get('retry-after')) % 1000).toBe(0);
    expect((await send(4_000_002)).status).toBe(200);
  });
  it('lets each role do exactly what the matrix says', async () => {
    const { headers, org, workspace } = await person();
    // The database keeps an Owner in place, so a second one stands behind while the roles change
    await t.asAdmin(async (admin) => {
      const id = newId('user');
      await admin`insert into churngrid.users (id, email, name) values (${id}, ${`stand-in${n}@harbour.example`}, 'Stand In')`;
      await admin`insert into churngrid.memberships (org_id, user_id, role) values (${org}, ${id}, 'owner')`;
    });
    const questions = await json(await call('GET /workspaces/:workspace/questions', org, headers, {}, workspace));
    // They belong to one question, and say so in the address
    const ofOne =
      /\/(overview|clients|map|recipe|versions|records|train|health|health\/list|digest|reports|runs|score|score\/find|score\/files|actions|forecast|impact|monitor|history|history\/lineage)$/;
    await madeFirst(org);
    for (const role of ROLES) {
      await t.asAdmin(
        (admin) => admin`update churngrid.memberships m set role = ${role} from churngrid.users u
                          where u.id = m.user_id and m.org_id = ${org} and u.name = 'Marta Ellis'`,
      );
      // Asked with a form that is not valid, so nothing really happens. Leaving takes an empty one, so it comes last
      for (const [route, { needs }] of Object.entries(ROUTES).filter(([r]) => r !== 'POST /leave')) {
        const asked =
          route.startsWith('GET') && ofOne.test(route) ? `${route}?goal=${questions.questions[0].id}` : route;
        const { status } = await call(asked, org, headers, { wrong: true }, workspace);
        // Those that read one thing are asked without saying which
        const read =
          route.startsWith('GET') &&
          !/\/(one|rows|preview|request|sent|timeline|compare|questions\/versions)$/.test(route);
        // Nobody is on a list of data health before there is a data map, nor scored before a version is live
        const early = route.endsWith('/health/list') ? 404 : route.endsWith('/score/find') ? 409 : undefined;
        const good = early ?? (read ? 200 : 422);
        expect(status, `${role} ${route}`).toBe(can(role, needs) ? good : 403);
      }
    }
    const refused = await t.asAdmin(
      (admin) =>
        admin`select distinct text from churngrid.ledger_entries where org_id = ${org} and type = 'access.denied'`,
    );
    expect(refused.map((r) => r.text)).toContain('Refused: Team, roles, company sign-on and SCIM');
    expect((await call('POST /leave', org, headers)).status).toBe(200);
    expect((await call('GET /team', org, headers)).status).toBe(404);
  });
  it('saves retraining rules only over the ones that the person saw', async () => {
    const { headers, org, workspace } = await person();
    const { questions } = await json(await call('GET /workspaces/:workspace/questions', org, headers, {}, workspace));
    const goal = questions[0].id;
    const save = (form: object) =>
      call('POST /workspaces/:workspace/monitor/rules', org, headers, { goal, auto: true, ...form }, workspace);
    // From a page that was open since before an update, which does not say what it saw
    const old = await save({ drift_at: 0.3, every_days: 60 });
    expect(old.status).toBe(422);
    expect((await json(old)).detail).toBe('The request was not understood. Load the page again.');
    expect(await json(await save({ seen: 1, drift_at: 0.3, every_days: 60 }))).toEqual({ number: 2 });
    const late = await save({ seen: 1, drift_at: 0.25, every_days: 30 });
    expect(late.status).toBe(403);
    expect((await json(late)).detail).toMatch('Somebody else saved this while you were changing it.');
    const monitor = `GET /workspaces/:workspace/monitor?goal=${goal}`;
    const { rules } = await json(await call(monitor, org, headers, {}, workspace));
    expect(rules).toMatchObject({ number: 2, drift_at: 0.3, every_days: 60 });
  });
  it('saves how long things are kept only over the times that the person saw', async () => {
    const { headers, org, workspace } = await person();
    const rules = async () =>
      (await json(await call('GET /workspaces/:workspace/privacy', org, headers, {}, workspace))).rules;
    const seen = await rules();
    const save = (form: object) =>
      call('POST /workspaces/:workspace/privacy/keep', org, headers, { ...seen, ...form }, workspace);
    // From a page that was open since before an update, which does not say what it saw
    const old = await save({ copyMonths: 36 });
    expect(old.status).toBe(422);
    expect((await json(old)).detail).toBe('The request was not understood. Load the page again.');
    expect(await rules()).toEqual(seen);
    expect((await save({ seen, copyMonths: 36 })).status).toBe(200);
    const late = await save({ seen, runMonths: 36 });
    expect(late.status).toBe(403);
    expect((await json(late)).detail).toMatch('Somebody else saved this while you were changing it.');
    expect(await rules()).toEqual({ ...seen, copyMonths: 36 });
  });
  it('looks the same for somebody else’s organisation as for one that does not exist', async () => {
    const mine = await person();
    n++;
    const theirs = await person();
    for (const route of Object.keys(ROUTES)) {
      const answers = await Promise.all(
        [mine.org, newId('organisation'), 'x'].map(async (org) => {
          const a = await call(route, org, theirs.headers, {}, mine.workspace);
          return `${a.status} ${await a.text()}`;
        }),
      );
      expect(new Set(answers).size, route).toBe(1);
      expect(answers[0], route).toMatch(/^404/);
    }
  });
  it('says how the installation is doing only to the Owners of the organisation that runs it', async () => {
    const mine = await person();
    n++;
    const others = await person();
    const look = async (who: typeof mine) => {
      const answer = await call('GET /installation', who.org, who.headers);
      const listed = await json(await app.request('/api/organisations', { headers: who.headers }));
      return { status: answer.status, runs: listed.organisations[0].runs, said: await json(answer) };
    };
    await madeFirst(mine.org);
    const first = await look(mine);
    expect(first).toMatchObject({ status: 200, runs: true, said: { release: 'v1.4.0', mail: true } });
    expect(first.said.parts).toHaveLength(7);
    expect(await look(others)).toMatchObject({ status: 404, runs: false });
    await t.asAdmin(async (admin) => {
      const [marta] =
        await admin`update churngrid.memberships set role = 'owner' where org_id = ${mine.org} returning user_id`;
      const id = newId('user');
      // The database keeps an Owner in place, so a second one comes first
      await admin`insert into churngrid.users (id, email, name) values (${id}, ${`behind${n}@harbour.example`}, 'Stand In')`;
      await admin`insert into churngrid.memberships (org_id, user_id, role) values (${mine.org}, ${id}, 'owner')`;
      await admin`update churngrid.memberships set role = 'admin' where org_id = ${mine.org} and user_id = ${marta?.user_id}`;
    });
    expect((await look(mine)).status).toBe(403);
  });
  it('opens a workspace only through its own organisation', async () => {
    const mine = await person();
    n++;
    const theirs = await person();
    const route = 'GET /workspaces/:workspace/audit';
    expect((await call(route, mine.org, mine.headers, {}, mine.workspace)).status).toBe(200);
    expect((await call(route, theirs.org, theirs.headers, {}, mine.workspace)).status).toBe(404);
  });
  it('asks again before versions go live without a second person', async () => {
    const { headers, org, workspace } = await person();
    const at = `/api/organisations/${org}/workspaces/${workspace}/versions/approval`;
    await t.asAdmin((admin) => admin`update churngrid.sessions set proved_at = now() - interval '11 minutes'`);
    expect((await post(at, { on: true }, headers)).status).toBe(200);
    const answer = await post(at, { on: false }, headers);
    expect(answer.status).toBe(403);
    expect((await json(answer)).type).toMatch(/confirm-it-is-you$/);
  });
  it('asks again before a key is made or replaced', async () => {
    const { headers, org, workspace } = await person();
    const at = `/api/organisations/${org}/workspaces/${workspace}/keys`;
    const form = { name: 'CRM nightly job', can: ['scores:read'], days: 90, addresses: [] };
    const { id, key } = await json(await post(at, form, headers));
    const { keys } = await json(await app.request(at, { headers }));
    expect(keys).toMatchObject([{ id, person: 'Marta Ellis', status: 'active' }]);
    await t.asAdmin((admin) => admin`update churngrid.sessions set proved_at = now() - interval '11 minutes'`);
    for (const [path, body] of [
      [at, { ...form, name: 'Another' }],
      [`${at}/replace`, { id }],
    ] as const) {
      const answer = await post(path, body, headers);
      expect(answer.status, path).toBe(403);
      expect((await json(answer)).type, path).toMatch(/confirm-it-is-you$/);
    }
    // Another system needs no cookie and no origin, and a cookie by itself opens nothing
    const authorization = `Bearer ${key}`;
    const called = await app.request('/v1/key', { headers: { authorization } });
    expect(called.headers.get('cache-control')).toBe('no-store');
    expect(await json(called)).toMatchObject({ name: 'CRM nightly job' });
    expect((await app.request('/v1/key', { headers })).status).toBe(401);
    expect((await app.request('/v1/nothing', { method: 'POST', headers: { authorization } })).status).toBe(404);
    // Nothing that is sent is read before the key is known
    const large = { method: 'POST', body: 'x'.repeat(3_000_000), headers: { authorization: 'Bearer nobody' } };
    expect((await app.request('/v1/goals/any/scores', large)).status).toBe(401);
    expect((await post(`${at}/revoke`, { id }, headers)).status).toBe(200);
    expect((await app.request('/v1/key', { headers: { authorization } })).status).toBe(401);
    const { entries } = await json(
      await app.request(`/api/organisations/${org}/workspaces/${workspace}/audit`, { headers }),
    );
    expect(entries[0]).toMatchObject({ type: 'access.denied', about: 'CRM nightly job', who: 'CRM nightly job' });
  });
  it('gives the trail as lines, and understands no filter it does not know', async () => {
    const { headers, org } = await person();
    const copied = await call('POST /audit/copy', org, headers, { group: 'Settings' });
    expect(copied.headers.get('content-type')).toBe('application/x-ndjson');
    expect(copied.headers.get('cache-control')).toBe('no-store');
    const texts = (await copied.text()).trimEnd().split('\n');
    expect(texts.map((l) => JSON.parse(l).text)).toEqual(['Workspace created', 'Organisation created']);
    for (const [query, status] of [
      ['?group=People&days=7&search=a', 200],
      ['?group=Nothing', 422],
      ['?before=-1', 422],
      ['?sql=1', 422],
    ])
      expect((await app.request(`/api/organisations/${org}/audit${query}`, { headers })).status, `${query}`).toBe(
        status,
      );
  });
  it('closes what is being deleted to every change but a few, until an Owner cancels (FR-157)', async () => {
    const { headers, org, workspace } = await person();
    const at = (whole: boolean) => `/api/organisations/${org}${whole ? '' : `/workspaces/${workspace}`}`;
    const { id, key } = await json(
      await post(`${at(false)}/keys`, { name: 'CRM', can: ['scores:read'], days: 90, addresses: [] }, headers),
    );
    const withKey = () => app.request('/v1/key', { headers: { authorization: `Bearer ${key}` } });
    const listed = async () => (await json(await app.request('/api/organisations', { headers }))).organisations[0];
    // One that is spelled wrong would leave its route closed, and nobody would know why
    expect([...WHILE_CLOSED].filter((route) => !(route in ROUTES))).toEqual([]);
    const changes = Object.keys(ROUTES).filter((r) => !r.startsWith('GET'));
    for (const whole of [false, true]) {
      const here = whole ? 'organisation' : 'workspace';
      await t.asAdmin((admin) => admin`update churngrid.sessions set proved_at = now() - interval '11 minutes'`);
      const late = await post(`${at(whole)}/delete`, { name: 'UK' }, headers);
      expect((await json(late)).type).toMatch(/confirm-it-is-you$/);
      await t.asAdmin((admin) => admin`update churngrid.sessions set proved_at = now()`);
      const wrong = await post(`${at(whole)}/delete`, { name: 'Another' }, headers);
      expect(wrong.status).toBe(422);
      expect((await json(wrong)).errors).toMatchObject([{ field: 'name' }]);
      expect((await listed()).gone ?? (await listed()).workspaces[0].gone).toBeNull();

      const { name } = whole ? await listed() : (await listed()).workspaces[0];
      expect((await post(`${at(whole)}/delete`, { name }, headers)).status).toBe(200);
      const { gone, workspaces } = await listed();
      const days = (Date.parse(whole ? gone : workspaces[0].gone) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThan(30.1);
      expect([gone, workspaces[0].gone].filter(Boolean)).toHaveLength(1);

      // With a form that is not valid, so that whatever is let through does nothing
      for (const route of changes.filter((r) => whole || r.includes(':workspace'))) {
        const answer = await call(route, org, headers, { wrong: true }, workspace);
        expect(answer.status, `${here} ${route}`).toBe(WHILE_CLOSED.has(route) ? 422 : 403);
        if (answer.status === 403) expect((await json(answer)).detail).toContain(`This ${here} is closed`);
      }
      const piece = await app.request(`${at(false)}/uploads/${newId('upload')}/pieces/0`, {
        method: 'PUT',
        body: randomBytes(100),
        headers: { origin: HOME, 'content-type': 'application/octet-stream', ...headers },
      });
      expect(piece.status).toBe(403);
      expect((await json(piece)).detail).toContain('is closed');
      expect((await withKey()).status).toBe(403);
      // Looking is never stopped, so that people can take with them what they need
      expect((await app.request(`${at(false)}/sources`, { headers })).status).toBe(200);
      expect((await app.request(`${at(true)}/team`, { headers })).status).toBe(200);
      // One workspace closes nothing of the organisation
      if (!whole) expect((await call('POST /invitations', org, headers, { wrong: true })).status).toBe(422);

      expect((await post(`${at(whole)}/delete`, { name }, headers)).status).toBe(403);
      expect((await post(`${at(whole)}/delete/cancel`, {}, headers)).status).toBe(200);
      expect((await post(`${at(whole)}/delete/cancel`, {}, headers)).status).toBe(403);
      expect((await withKey()).status).toBe(200);
      expect((await call('POST /workspaces/:workspace/keys', org, headers, { wrong: true }, workspace)).status).toBe(
        422,
      );
    }
    expect((await post(`${at(false)}/keys/revoke`, { id }, headers)).status).toBe(200);
  });
  describe('after ChurnGrid went back to a backup, until that was compared (issue 3)', () => {
    const SAYS = 'went back to an earlier backup';
    const goneBack = async (work: () => Promise<void>) => {
      await t.asAdmin((admin) => admin`update churngrid.notes_kept set line = null`);
      try {
        await work();
      } finally {
        await t.asAdmin((admin) => admin`update churngrid.notes_kept set line = churngrid.line_now()`);
      }
    };
    const sendPiece = (org: string, workspace: string, headers: Record<string, string>) =>
      app.request(`/api/organisations/${org}/workspaces/${workspace}/uploads/up_1/pieces/0`, {
        method: 'PUT',
        body: randomBytes(100),
        headers: { origin: HOME, 'content-type': 'application/octet-stream', ...headers },
      });

    it('refuses an Owner every route that is not named, and opens all of them again', async () => {
      const { headers, org, workspace } = await person();
      await madeFirst(org);
      // Nothing that changes or copies something may be named
      expect([...WHILE_COMPARING].filter((route) => !(route in ROUTES) || !route.startsWith('GET'))).toEqual([]);
      // With a form that is not valid, so that whatever is let through does nothing
      const ask = (route: string) => call(route, org, headers, { wrong: true }, workspace);
      pieces.length = 0;
      await goneBack(async () => {
        for (const route of Object.keys(ROUTES)) {
          const answer = await ask(route);
          expect(answer.status, route).toBe(WHILE_COMPARING.has(route) ? 200 : 403);
          if (WHILE_COMPARING.has(route)) continue;
          const { detail } = await json(answer);
          expect(detail, route).toContain(SAYS);
          expect(detail, route).toContain('docs/RUNNING.md');
        }
        const piece = await sendPiece(org, workspace, headers);
        expect(piece.status).toBe(403);
        expect((await json(piece)).detail).toContain(SAYS);
        // What is only about the person stays, and says why the rest is closed
        for (const path of ['/api/me', '/api/account'])
          expect((await app.request(path, { headers })).status, path).toBe(200);
        const { organisations } = await json(await app.request('/api/organisations', { headers }));
        expect(organisations).toMatchObject([{ id: org, held: true, runs: true, workspaces: [] }]);
      });
      expect(pieces).toEqual([]);
      for (const route of Object.keys(ROUTES).filter((r) => r !== 'POST /leave')) {
        const answer = await ask(route);
        if (answer.status === 403) expect((await json(answer)).detail, route).not.toContain(SAYS);
      }
      expect((await ask('GET /team')).status).toBe(200);
      expect((await ask('POST /members/role')).status).toBe(422);
      expect((await sendPiece(org, workspace, headers)).status).toBe(200);
      const { organisations } = await json(await app.request('/api/organisations', { headers }));
      expect(organisations).toMatchObject([{ id: org, held: false, workspaces: [{ id: workspace }] }]);
    });

    it('gives nobody who was removed since the time to become the last Owner', async () => {
      // An Owner in the backup, and nobody any more when ChurnGrid went back to it
      const removed = await person();
      const { org } = removed;
      const other = newId('user');
      await t.asAdmin(async (admin) => {
        await admin`insert into churngrid.users (id, email, name) values (${other}, ${`stays${n}@harbour.example`}, 'Dana Reed')`;
        await admin`insert into churngrid.memberships (org_id, user_id, role) values (${org}, ${other}, 'owner')`;
      });
      const members = () =>
        t.asAdmin(
          (admin) => admin`select user_id, role, status from churngrid.memberships where org_id = ${org} order by 1`,
        );
      const before = [...(await members())];
      const tries: [string, object][] = [
        ['POST /members/role', { id: other, role: 'viewer' }],
        ['POST /members/remove', { id: other }],
        ['POST /invitations', { name: 'Robin Hale', email: `more${n}@harbour.example`, role: 'owner' }],
      ];
      await goneBack(async () => {
        for (const [route, form] of tries) {
          const answer = await call(route, org, removed.headers, form);
          expect(answer.status, route).toBe(403);
          expect((await json(answer)).detail, route).toContain(SAYS);
        }
        expect([...(await members())]).toEqual(before);
      });
      // The same request is a good one. Only the state had refused it
      const [route, form] = tries[0] ?? ['', {}];
      expect((await call(route, org, removed.headers, form)).status).toBe(200);
      expect((await members()).find((m) => m.user_id === other)).toMatchObject({ role: 'viewer' });
    });
  });
  it('takes a piece of a file from those who may build, and only as one', async () => {
    const { headers, org, workspace } = await person();
    const put = (body: Uint8Array | string, more: Record<string, string> = {}, at = org, number = '3') =>
      app.request(`/api/organisations/${at}/workspaces/${workspace}/uploads/up_1/pieces/${number}`, {
        method: 'PUT',
        body: body as Exclude<RequestInit['body'], undefined>,
        headers: { origin: HOME, 'content-type': 'application/octet-stream', ...headers, ...more },
      });
    pieces.length = 0;
    expect((await put(new Uint8Array(PIECE))).status).toBe(200);
    expect(pieces).toMatchObject([{ org, upload: 'up_1', number: 3, bytes: PIECE }]);
    expect((await put(new Uint8Array(PIECE + 1))).status).toBe(413);
    for (const more of [
      { 'content-type': 'application/json' },
      { origin: 'https://evil.example' },
      { 'x-churngrid-token': 'x'.repeat(43) },
    ])
      expect((await put('x', more)).status).toBe(403);
    expect((await put('x', { cookie: '' })).status).toBe(401);
    expect((await put('x', {}, newId('organisation'))).status).toBe(404);
    // A longer body is only for this address
    for (const number of ['x', '12345', '3/4']) expect((await put('x', {}, org, number)).status).toBe(403);
    expect(pieces).toHaveLength(1);

    let go = () => {};
    hold = new Promise((done) => {
      go = done;
    });
    const refused: Response[] = [];
    const many = Array.from({ length: 30 }, async () => {
      const answer = await put('x');
      if (answer.status === 429) refused.push(answer);
      return answer;
    });
    await expect.poll(() => refused.length, { timeout: 20_000 }).toBe(6);
    expect(refused[0]?.headers.get('retry-after')).toBe('2');
    go();
    hold = undefined;
    const all = (await Promise.all(many)).map((a) => a.status);
    expect(all.filter((s) => s === 200)).toHaveLength(24);

    await t.asAdmin(async (admin) => {
      const id = newId('user');
      await admin`insert into churngrid.users (id, email, name) values (${id}, ${`second${n}@harbour.example`}, 'Stand In')`;
      await admin`insert into churngrid.memberships (org_id, user_id, role) values (${org}, ${id}, 'owner')`;
      await admin`update churngrid.memberships m set role = 'manager' from churngrid.users u
                   where u.id = m.user_id and m.org_id = ${org} and u.name = 'Marta Ellis'`;
    });
    expect((await put('x')).status).toBe(403);
  });
  it('needs a full session', async () => {
    const cookie = (await signIn(await account())).set.split(';')[0] ?? '';
    const { token } = await json(await app.request('/api/me', { headers: { cookie } }));
    for (const route of Object.keys(ROUTES)) {
      expect((await call(route, 'x', {})).status, route).toBe(401);
      expect((await call(route, 'x', { cookie, 'x-churngrid-token': token })).status, route).toBe(403);
    }
  });
});

describe('company sign-on', () => {
  const at = (path: string, org: string) => `/api/organisations/${org}/sign-on${path}`;
  /** The answer of a provider, posted by its page and so from its own site. */
  const comeBack = (acs: string, saml: string, cookie: string) =>
    app.request(new URL(acs).pathname, {
      method: 'POST',
      body: new URLSearchParams({ SAMLResponse: saml }).toString(),
      headers: { origin: 'https://id.harbour.example', 'content-type': 'application/x-www-form-urlencoded', cookie },
    });
  const trip = (answer: Response) => answer.headers.get('set-cookie')?.split(';')[0] ?? '';

  it('goes to the provider and back, for a test, a sign-in and a risky change', async () => {
    const { headers, org } = await person();
    const provider = await StandInSaml.make();
    const domain = `firm${n}.example`;
    const email = `robin@${domain}`;
    await post(at('/domains', org), { name: domain }, headers);
    record = (await json(await app.request(at('', org), { headers }))).domains[0].record;
    expect((await post(at('/domains/check', org), { name: domain }, headers)).status).toBe(200);
    const details = { protocol: 'saml', name: 'Harbour ID', metadata: provider.metadata() };
    expect((await post(at('/provider', org), details, headers)).status).toBe(200);

    const go = async (asked: Response, faults = {}) => {
      expect(asked.status).toBe(200);
      const set = asked.headers.get('set-cookie');
      for (const part of ['__Host-churngrid-sign-on=', 'Path=/', 'Secure', 'HttpOnly', 'SameSite=None', 'Max-Age=600'])
        expect(set).toContain(part);
      const said = StandInSaml.read((await json(asked)).address);
      return comeBack(said.acs, provider.answer({ ...said, email }, faults), trip(asked));
    };
    const tested = await go(await post(at('/test', org), {}, headers));
    expect([tested.status, tested.headers.get('location')]).toEqual([303, '/sign-on?kind=test&outcome=ok']);
    const wrong = await go(await post(at('/test', org), {}, headers), { audience: 'https://other.example' });
    expect(wrong.headers.get('location')).toBe('/sign-on?kind=test&outcome=audience');
    const usual = { on: true, firstRole: 'viewer' };
    expect((await post(at('/switch', org), usual, headers)).status).toBe(200);

    const back = await go(await post('/api/auth/sign-on', { email }));
    expect([back.status, back.headers.get('location')]).toEqual([303, '/workspaces']);
    const cookie = `__Host-churngrid=${cookies(back)['__Host-churngrid']}`;
    expect(back.headers.getSetCookie().find((c) => c.startsWith('__Host-churngrid='))).toContain('SameSite=Lax');
    const me = await json(await app.request('/api/me', { headers: { cookie } }));
    expect(me).toMatchObject({ email, next: 'ready', through: true });
    // Somebody signing in is told what is theirs to know, and the rest is in the trail
    const no = await go(await post('/api/auth/sign-on', { email }), { audience: 'https://other.example' });
    expect(no.headers.get('location')).toBe('/sign-in?sign-on=refused');
    const { entries } = await json(await app.request(`/api/organisations/${org}/audit?group=Sign-in`, { headers }));
    expect(entries[0]).toMatchObject({ who: 'ChurnGrid', text: expect.stringContaining('made for another service') });

    const mine = { cookie, 'x-churngrid-token': me.token };
    const again = await go(await post('/api/auth/again/company/begin', {}, mine));
    expect(again.headers.get('location')).toBe('/sign-on?kind=again&outcome=ok');
  });
  it('takes an answer only in the browser that asked, and nothing else from another site', async () => {
    const acs = `https://churngrid.example/api/sign-on/${newId('organisation')}/saml`;
    for (const cookie of ['', '__Host-churngrid-sign-on=made-up']) {
      const answer = await comeBack(acs, 'AAAA', cookie);
      expect([answer.status, answer.headers.get('location')]).toEqual([303, '/sign-in?sign-on=old']);
    }
    expect((await comeBack(acs, 'A'.repeat(300_000), '')).status).toBe(413);
    for (const path of [`${acs}/more`, acs.replace(/\/saml$/, '/oidc'), acs.replace('sign-on', 'auth')])
      expect((await comeBack(path, 'AAAA', '')).status, path).toBe(403);
    const link = await app.request('/api/sign-on/x/oidc?code=a&state=b');
    expect(link.headers.get('location')).toBe('/sign-in?sign-on=old');
  });
});

describe('secrets', () => {
  /** Whatever way it might have been written down. */
  const forms = (secret: string) => {
    const bytes = Buffer.from(secret);
    return [secret, bytes.toString('hex'), bytes.toString('base64url'), encodeURIComponent(secret)];
  };
  it('are nowhere that somebody could read them, and a copy of the database without the key opens none (T-7, T-8)', async () => {
    const said: string[] = [];
    const planted: Record<string, string> = {};
    const plant = (name: string) => {
      planted[name] = `planted ${name} ${randomBytes(9).toString('base64')}`;
      return planted[name];
    };
    // One that would reach the other end, and one where everything that leaves breaks with the secret in its words
    const reached = { connect: async () => ({ destroy: () => {} }) } as unknown as Outside;
    const breaks = {
      send: async (_: object, request: object) => Promise.reject(new Error(JSON.stringify(request))),
    } as unknown as Outside;
    const parts = { db: t.db, vault };
    const whole = makeApi({
      auth,
      ...services(),
      webhooks: new Webhooks({ ...parts, outside: reached }),
      enrich: new Enrich({ ...parts, outside: breaks }),
      address: HOME,
      log: (entry) => said.push(JSON.stringify(entry)),
    });
    const printed = (['stdout', 'stderr'] as const).map((name) =>
      vi.spyOn(process[name], 'write').mockImplementation((text) => said.push(String(text)) > 0),
    );

    const { headers, org, workspace } = await person();
    planted.session = headers.cookie.split('=')[1] ?? '';
    const ask = (path: string, body: object, method = 'POST') =>
      whole.request(path, {
        method,
        headers: { ...headers, origin: HOME, 'content-type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
      });
    const inOrg = `/api/organisations/${org}`;
    const inWorkspace = `${inOrg}/workspaces/${workspace}`;
    /** What is said once, to whoever made it. */
    const once = async (path: string, body: object) => {
      const answer = await ask(path, body);
      expect(answer.status, path).toBe(200);
      return json(answer);
    };
    const key = await once(`${inWorkspace}/keys`, { name: 'Nightly', can: ['scores:read'], days: 90, addresses: [] });
    planted['API key'] = key.key;
    planted['directory token'] = (await once(`${inOrg}/directory/tokens`, {})).token;
    const [code = ''] = (await once('/api/account/recovery-codes', {})).recoveryCodes;
    planted['recovery code'] = code;
    const url = `https://hooks.harbour.example/${randomBytes(9).toString('hex')}`;
    planted['webhook address'] = url;
    planted['webhook secret'] = (await once(`${inWorkspace}/webhooks`, { url, events: ['run.finished'] })).secret;
    const at = {
      kind: 'postgres',
      host: 'db.harbour.example',
      port: 5432,
      database: 'crm',
      user: 'reader',
      authority: '',
    };
    await once(`${inWorkspace}/connections`, { ...at, password: plant('database password') });
    // Whoever has it can read the file, so it is a secret too
    await once(`${inWorkspace}/connections/link`, { link: `https://files.harbour.example/${plant('link to a file')}` });
    // And what is refused, which is where words are often repeated
    const refused: [string, object][] = [
      [`${inWorkspace}/connections`, { ...at, port: 22, password: plant('refused database password') }],
      [`${inWorkspace}/connections`, { ...at, wrong: true, password: plant('misplaced database password') }],
      [`${inWorkspace}/connections/link`, { link: `http://files.harbour.example/${plant('refused link to a file')}` }],
      [`${inWorkspace}/outside/jev`, { key: plant('Jev key'), limit: 20 }],
      [`${inWorkspace}/outside/companies`, { key: plant('Companies House key') }],
      [
        `${inOrg}/sign-on/provider`,
        { protocol: 'oidc', name: 'Id', issuer: 'https://id.example', clientId: 'x', secret: plant('client secret') },
      ],
      ['/api/auth/sign-in', { email: 'nobody@harbour.example', password: plant('wrong password') }],
      ['/api/auth/reset', { link: plant('link'), password: plant('new password') }],
      ['/api/auth/again', { recovery: plant('wrong recovery code') }],
    ];
    for (const [path, body] of refused) {
      const answer = await ask(path, body);
      expect(answer.status, path).toBeGreaterThan(399);
      said.push(await answer.text());
    }
    // A job that breaks with the secret in its words, and says nothing of them
    const worker = new Worker({
      db: t.db,
      pollMs: 20,
      handlers: {
        connect: { run: () => Promise.reject(new Error(`No answer to ${planted['database password']}`)) },
      },
      log: (entry) => said.push(JSON.stringify(entry)),
    }).start();
    await expect.poll(() => said.filter((text) => text.includes('"kind":"connect"')).length).toBeGreaterThan(0);
    await worker.stop();
    for (const page of ['/audit', '/directory', '/sign-on'])
      said.push(await (await ask(inOrg + page, {}, 'GET')).text());
    for (const page of ['/audit', '/connections', '/keys', '/outside'])
      said.push(await (await ask(inWorkspace + page, {}, 'GET')).text());
    for (const one of printed) one.mockRestore();

    // Everything that a backup of the database holds
    const copy = await t.asAdmin(async (admin) => {
      const tables = await admin<{ name: string }[]>`
        select table_name as name from information_schema.tables where table_schema = 'churngrid'`;
      const rows = await Promise.all(
        tables.map(({ name }) => admin`select to_jsonb(t)::text as row from churngrid.${admin(name)} t`),
      );
      return rows.flat().map((r) => String(r.row));
    });
    expect(Object.keys(planted)).toHaveLength(18);
    for (const [name, secret] of Object.entries(planted))
      for (const form of forms(secret)) {
        expect(
          said.filter((text) => text.includes(form)),
          `${name} was said`,
        ).toEqual([]);
        expect(
          copy.filter((text) => text.includes(form)),
          `${name} is in the database`,
        ).toEqual([]);
      }

    const sealed = await t.asAdmin(
      (admin) => admin<{ id: string; purpose: Purpose; workspace: string | null }[]>`
        select id, purpose, workspace_id as workspace from churngrid.sealed_values where org_id = ${org}`,
    );
    expect(sealed.map((s) => s.purpose).sort()).toEqual([
      'authenticator.key',
      'source.credential',
      'source.credential',
      'webhook.address',
      'webhook.secret',
    ]);
    const open = (using: Vault, { id, purpose, workspace: workspaceId }: (typeof sealed)[number]) => {
      const tenant = { orgId: org, actor: ACTOR, ...(workspaceId ? { workspaceId } : {}) };
      return t.db.withTenant(tenant, (tx) => using.open(tx, tenant, purpose, id));
    };
    const thief = new Vault(new LocalKey(randomBytes(32)));
    for (const one of sealed) {
      expect(await open(vault, one)).toBeTruthy();
      await expect(open(thief, one), one.purpose).rejects.toThrow();
    }
  });
});

describe('every request', () => {
  it.each([
    ['another site', { origin: 'https://evil.example' }],
    ['a site with a similar name', { origin: 'https://churngrid.example.evil.example' }],
    ['no site at all', { origin: '' }],
    ['a plain form', { 'content-type': 'text/plain' }],
  ])('from %s cannot change anything', async (_, headers) => {
    const answer = await post('/api/auth/forgot', { email: 'a@harbour.example' }, headers);
    expect(answer.status).toBe(403);
    expect(answer.headers.get('content-type')).toBe('application/problem+json');
  });
  it('that is not understood is refused, and says nothing about the inside', async () => {
    for (const body of ['', 'null', '[]', '{"email":1}', '{"email":"a@b.example","password":"x","more":1}']) {
      const answer = await post('/api/auth/sign-in', body);
      expect(answer.status, body).toBe(422);
      expect((await json(answer)).detail).toBe('The request was not understood. Load the page again.');
    }
    expect((await post('/api/auth/sign-in', { email: 'x'.repeat(70_000), password: 'x' })).status).toBe(413);
    expect((await app.request('/api/nothing')).status).toBe(404);
  });
  it('names each field that needs changing', async () => {
    const answer = await post('/api/auth/sign-up', {
      organisation: '',
      name: 'M',
      email: 'fernhill',
      password: PASSWORD,
    });
    expect(answer.status).toBe(422);
    expect((await json(answer)).errors.map((e: { field: string }) => e.field)).toEqual(['organisation', 'email']);
  });
  it('is never kept by a browser or a proxy', async () => {
    const answer = await app.request('/api/me');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(answer.headers.get('content-security-policy')).toContain("default-src 'none'");
  });
  it('that fails inside says so without details, and writes down only the kind', async () => {
    const signIn = () => Promise.reject(new RangeError('secret words'));
    const broken = { signIn, directory: {} } as unknown as Auth;
    const answer = await makeApi({ auth: broken, ...services(), address: HOME, log: (e) => log.push(e) }).request(
      '/api/auth/sign-in',
      {
        method: 'POST',
        body: '{"email":"a@b.example","password":"x"}',
        headers: { origin: HOME, 'content-type': 'application/json' },
      },
    );
    expect(answer.status).toBe(500);
    expect(await answer.text()).not.toContain('secret');
    expect(log).toEqual([{ event: 'request-failed', route: 'POST /api/auth/sign-in', error: 'RangeError' }]);
  });
  it('takes the address from our own proxy, not from the person', async () => {
    const made = { 'x-forwarded-for': `10.9.8.${n}, 198.51.100.200` };
    for (let i = 0; i < 41; i++)
      await post(
        '/api/auth/forgot',
        { email: `x${i}@harbour.example` },
        { 'x-forwarded-for': `10.0.0.${i}, 198.51.100.200` },
      );
    expect((await post('/api/auth/forgot', { email: 'y@harbour.example' }, made)).status).toBe(429);
    expect((await post('/api/auth/forgot', { email: 'y@harbour.example' })).status).toBe(202);
  });
});
