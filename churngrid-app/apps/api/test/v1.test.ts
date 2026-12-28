import { Fault, KEY_PERMISSIONS, type KeyPermission } from '@churngrid/contract';
import { eq, schema, type Tenant } from '@churngrid/db';
import { Keys } from '@churngrid/keys';
import { Lists } from '@churngrid/scores';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { twoRuns } from '../../../packages/scores/test/runs.ts';
import { PerMinute } from '../src/answers.ts';
import { makePublic, V1_ROUTES } from '../src/v1.ts';

let t: TestDatabase;
let keys: Keys;
let harbour: Required<Tenant>;
const log: object[] = [];
beforeAll(async () => {
  t = await startDatabase();
  keys = new Keys(t.db);
  harbour = await makeTenant(t.db);
});
afterAll(() => t?.stop());
beforeEach(() => {
  log.length = 0;
});
let n = 0;
const make = (can: KeyPermission[], more = {}) =>
  keys.make(harbour, { name: `Key ${++n}`, can, days: 30, addresses: [], ...more });
const parts = () => ({ keys, lists: new Lists(t), address: 'https://churngrid.example', proxies: 1 });
const open = (options = {}) => makePublic({ ...parts(), log: (entry) => log.push(entry), ...options });
const ask = (app: ReturnType<typeof open>, path: string, authorization: string, address = '203.0.113.7') =>
  app.request(path, { headers: { authorization, 'x-forwarded-for': address } });

describe('the public API', () => {
  it('says what a key can do and when it ends', async () => {
    const { id, key, name } = await make(['scores:read']);
    const answer = await ask(open(), '/key', `Bearer ${key}`);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      id,
      name,
      workspace: { id: harbour.workspaceId, name: 'Harbour IT Support main' },
      permissions: ['scores:read'],
      expires_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.+Z$/),
    });
  });
  it('gives the same answer to every wrong key, whatever was asked for', async () => {
    const { id, key } = await make(['scores:read']);
    await keys.revoke(harbour, id);
    const app = open();
    const answers = await Promise.all(
      ['', 'Bearer', `Bearer ${key}`, `Bearer cg_${'A'.repeat(43)}`, `Basic ${key}`].flatMap((authorization) =>
        ['/key', '/nothing'].map(async (path) => {
          const a = await ask(app, path, authorization);
          expect(a.headers.get('www-authenticate')).toBe('Bearer');
          expect(a.headers.get('content-type')).toBe('application/problem+json');
          return `${a.status} ${await a.text()}`;
        }),
      ),
    );
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toMatch(/^401 .*bad-key/);
  });
  it('says so to a good key when there is nothing at an address', async () => {
    const { key } = await make(['scores:read']);
    const app = open();
    expect((await ask(app, '/nothing', `Bearer ${key}`)).status).toBe(404);
    const posted = await app.request('/key', { method: 'POST', headers: { authorization: `Bearer ${key}` } });
    expect(posted.status).toBe(404);
  });
  it('lets a key do exactly what it was given', async () => {
    const all = Object.keys(KEY_PERMISSIONS) as KeyPermission[];
    const routes = Object.fromEntries(all.map((needs) => [`GET /${needs}`, { needs, run: () => ({}) }]));
    const app = makePublic(parts(), routes);
    for (const given of all) {
      const { key } = await make([given]);
      for (const needs of all) {
        const { status } = await ask(app, `/${needs}`, `Bearer ${key}`);
        expect(status, `${given} for ${needs}`).toBe(given === needs ? 200 : 403);
      }
    }
  });
  it('has these routes, with these permissions, and no other', () => {
    // Written out a second time on purpose, as for the routes of the console
    expect(Object.entries(V1_ROUTES).map(([route, { needs }]) => [route, needs])).toEqual([
      ['GET /key', null],
      ['GET /goals/{goal}/runs', 'scores:read'],
      ['GET /goals/{goal}/runs/{run}/scores', 'scores:read'],
    ]);
  });
  it('believes only our own proxy about an address', async () => {
    const { key } = await make(['scores:read'], { addresses: ['203.0.113.7'] });
    const app = open();
    expect((await ask(app, '/key', `Bearer ${key}`, '198.51.100.1, 203.0.113.7')).status).toBe(200);
    expect((await ask(app, '/key', `Bearer ${key}`, '203.0.113.7, 198.51.100.1')).status).toBe(403);
  });
  it('that fails inside says so without details, and writes down only the route and the kind', async () => {
    const { key } = await make(['scores:read']);
    const fails = () => Promise.reject(new TypeError('secret words'));
    const app = makePublic(
      { ...parts(), log: (entry) => log.push(entry) },
      { 'GET /scores/:record': { needs: null, run: fails } },
    );
    const answer = await ask(app, '/scores/C-1002', `Bearer ${key}`);
    expect(answer.status).toBe(500);
    expect(await answer.text()).not.toContain('secret words');
    expect(log).toEqual([{ event: 'request-failed', route: 'GET /scores/:record', error: 'TypeError' }]);
  });
});

describe('runs and their scores', () => {
  const reading = async (runs: Awaited<ReturnType<typeof twoRuns>>) => {
    const { key } = await keys.make(runs.who, { name: `Key ${++n}`, can: ['scores:read'], days: 30, addresses: [] });
    const app = open();
    return async (path: string) => {
      const answer = await ask(app, `/goals/${path}`, `Bearer ${key}`);
      return { status: answer.status, body: await answer.json() };
    };
  };
  it('are listed a page at a time, and a question goes by its name or its ID', async () => {
    const made = await twoRuns(t.db);
    const read = await reading(made);
    const all = await read('clients-who-may-leave/runs');
    expect(all).toMatchObject({ status: 200, body: { next_cursor: null } });
    expect(all.body.runs.map((r: { run_id: string }) => r.run_id)).toEqual([made.last, made.first]);
    expect(await read(`${made.goal}/runs`)).toEqual(all);
    const one = await read('clients-who-may-leave/runs?limit=1');
    expect(one.body).toEqual({ runs: all.body.runs.slice(0, 1), next_cursor: expect.any(String) });
    const two = await read(`clients-who-may-leave/runs?limit=1&cursor=${one.body.next_cursor}`);
    expect(two.body).toEqual({ runs: all.body.runs.slice(1), next_cursor: null });
  });
  it('say who became high risk, without a name, and that they were read is written down', async () => {
    const made = await twoRuns(t.db);
    const read = await reading(made);
    const { body } = await read(`${made.goal}/runs/${made.last}/scores?became_high=true`);
    expect(body).toEqual({
      run_id: made.last,
      model_version: 1,
      scores: ['C-0', 'C-1'].map((record_id, n) => ({
        record_id,
        probability: 0.4322,
        band: 'high',
        ...(n === 0 ? { value_at_risk: { amount: 518, currency: 'GBP' } } : {}),
        reasons: [
          { fact: 'column:Support Plan', label: 'Support plan', value: 'None', points: 14.22 },
          { fact: 'tenure', label: 'Years as a client', value: 2.5, points: -1.2 },
        ],
      })),
      next_cursor: null,
    });
    const seen = [];
    let cursor = '';
    do {
      const { body } = await read(`${made.goal}/runs/latest/scores?limit=2${cursor && `&cursor=${cursor}`}`);
      // Another run is the latest by the second page, and this goes on with the one that it began
      expect(body.run_id).toBe(made.last);
      await t.asAdmin((admin) => admin`update churngrid.runs set at = now() where id = ${made.first}`);
      seen.push(...body.scores.map((s: { record_id: string }) => s.record_id));
      cursor = body.next_cursor;
    } while (cursor);
    expect(seen).toEqual(['C-0', 'C-1', 'C-2', 'C-3', 'C-4']);
    const written = await t.db.withTenant(made.who, (tx) =>
      tx
        .select()
        .from(schema.ledgerEntries)
        .where(eq(schema.ledgerEntries.type, 'scores.copied'))
        .orderBy(schema.ledgerEntries.seq),
    );
    // Once an hour for each list, however many pages it has
    expect(written).toMatchObject([
      { ref: made.last, text: 'Scores of a run read by another system', detail: { all: 5, became_high: true } },
      { ref: made.last, detail: { all: 5, became_high: false } },
    ]);
  });
  it('say everything that is wrong with a request, and nothing about another workspace', async () => {
    const [made, other] = [await twoRuns(t.db), await twoRuns(t.db)];
    const read = await reading(made);
    expect(await read(`${made.goal}/runs?limit=500&page=2`)).toMatchObject({
      status: 422,
      body: { errors: [{ field: 'limit' }, { field: 'page', message: 'There is nothing of this name here.' }] },
    });
    for (const cursor of ['x', "1'--", '-1', `999999999999999_${made.first}`, `${made.first}_1`])
      for (const list of ['runs', `runs/${made.last}/scores`])
        expect((await read(`${made.goal}/${list}?cursor=${cursor}`)).body.errors).toMatchObject([{ field: 'cursor' }]);
    for (const path of ['%00/runs', `${made.goal}/runs/%00/scores`]) expect((await read(path)).status, path).toBe(422);
    for (const path of [`${other.goal}/runs`, 'nothing-of-this-name/runs', `${made.goal}/runs/${other.last}/scores`])
      expect((await read(path)).status, path).toBe(404);
  });
});

/** A key that has the right shape. */
const key = (n: number) => `Bearer cg_${String(n).padStart(43, '0')}`;
const [GOOD, OTHER] = [key(7001), key(7002)];
const times = <T>(n: number, work: (i: number) => T | Promise<T>) =>
  Promise.all(Array.from({ length: n }, (_, i) => work(i)));
/** Knows two keys, and counts how often it was asked. */
const counting = () => {
  let looks = 0;
  const entered = { id: 'x', tenant: harbour, workspace: '', can: [], expiresAt: new Date(), name: '' };
  const stand = {
    enter: async (given: string) => {
      looks++;
      if (![GOOD, OTHER].includes(`Bearer ${given}`)) throw new Fault('bad-key', '');
      return entered;
    },
  } as unknown as Keys;
  return { app: open({ keys: stand }), looks: () => looks };
};

describe('the limit of requests', () => {
  afterEach(() => vi.useRealTimers());
  it('lets so many through in a minute, and says how long to wait', () => {
    vi.useFakeTimers({ now: new Date('2026-12-28T10:00:15Z') });
    const limit = new PerMinute(3);
    expect([1, 2, 3, 4].map(() => limit.over('a'))).toEqual([undefined, undefined, undefined, 45]);
    expect(limit.wait('a')).toBe(45);
    expect(limit.over('b')).toBeUndefined();
    vi.setSystemTime(new Date('2026-12-28T10:01:00Z'));
    expect(limit.wait('a')).toBeUndefined();
    expect(limit.over('a')).toBeUndefined();
  });
  it('holds for one key, before the database is asked', async () => {
    // The count begins again with each minute, so this one stands still
    vi.useFakeTimers({ now: new Date(), toFake: ['Date'] });
    const { app, looks } = counting();
    expect((await ask(app, '/key', GOOD)).status).toBe(200);
    const answers = await times(600, () => ask(app, '/key', GOOD));
    expect(looks()).toBe(600);
    const refused = answers.filter((a) => a.status === 429);
    expect(refused).toHaveLength(1);
    expect(Number(refused[0]?.headers.get('retry-after'))).toBeGreaterThan(0);
    const before = looks();
    expect((await ask(app, '/key', GOOD)).status).toBe(429);
    expect(looks()).toBe(before);
    expect((await ask(app, '/key', OTHER)).status).toBe(200);
  });
  it('holds for wrong keys from one address, and not for a good one from the same office', async () => {
    vi.useFakeTimers({ now: new Date(), toFake: ['Date'] });
    const { app, looks } = counting();
    expect((await ask(app, '/key', GOOD)).status).toBe(200);
    await times(600, (i) => ask(app, '/key', key(i)));
    const before = looks();
    expect((await ask(app, '/key', key(601))).status).toBe(429);
    expect(looks()).toBe(before);
    expect((await ask(app, '/key', GOOD)).status).toBe(200);
    expect((await ask(app, '/key', key(601), '203.0.113.8')).status).toBe(401);
  });
  it('counts nobody whose address is not known, since that could be anybody', async () => {
    const { app } = counting();
    const unknown = (authorization: string) => app.request('/key', { headers: { authorization } });
    await times(601, (i) => unknown(key(i)));
    expect((await unknown(GOOD)).status).toBe(200);
  });
  it('has room for so many and no more', () => {
    const limit = new PerMinute(0);
    for (let i = 0; i < 100_000; i++) limit.over(String(i));
    expect(limit.over('one more')).toBeUndefined();
    expect(limit.over('7')).toBeGreaterThan(0);
  });
  it('does not count what cannot be a key, which any page on the web could send', async () => {
    const { app, looks } = counting();
    const answers = await times(700, () => ask(app, '/key', 'Bearer x'));
    expect(new Set(answers.map((a) => a.status))).toEqual(new Set([401]));
    expect(looks()).toBe(0);
    expect((await ask(app, '/key', GOOD)).status).toBe(200);
  });
});
