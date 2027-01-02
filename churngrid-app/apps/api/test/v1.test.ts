import { Fault, KEY_PERMISSIONS, type KeyPermission } from '@churngrid/contract';
import { eq, schema, type Tenant } from '@churngrid/db';
import { Keys } from '@churngrid/keys';
import { Lists } from '@churngrid/scores';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { question } from '../../../packages/models/test/question.ts';
import { ONE, standIn, twoRuns } from '../../../packages/scores/test/runs.ts';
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
  asked.length = 0;
});
let n = 0;
const make = (can: KeyPermission[], more = {}) =>
  keys.make(harbour, { name: `Key ${++n}`, can, days: 30, addresses: [], ...more });
const { single, batches, records, asked, sent } = standIn();
const parts = () => ({
  keys,
  lists: new Lists(t),
  batches,
  records,
  single,
  address: 'https://churngrid.example',
});
const open = (options = {}) => makePublic({ ...parts(), log: (entry) => log.push(entry), ...options });
const ask = (app: ReturnType<typeof open>, path: string, authorization: string, address = '203.0.113.7') =>
  app.request(path, { headers: { authorization, 'x-forwarded-for': address } });
// biome-ignore lint/suspicious/noExplicitAny: a test looks inside an answer
const json = (answer: Response): Promise<any> => answer.json();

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
      ['POST /goals/{goal}/scores', 'scores:write'],
      ['GET /goals/{goal}/scores/{record_id}', 'scores:read'],
      ['POST /goals/{goal}/batches', 'scores:write'],
      ['GET /goals/{goal}/batches/{batch}', 'scores:read'],
      ['GET /goals/{goal}/runs', 'scores:read'],
      ['GET /goals/{goal}/runs/{run}/scores', 'scores:read'],
      ['PUT /tables/{table}/records/{id}', 'records:write'],
      ['GET /goals/{goal}/models', 'models:read'],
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

describe('one score', () => {
  const asking = async (more: Record<string, string> = {}, options = {}) => {
    const { key } = await make(['scores:write', 'scores:read']);
    const app = open(options);
    return async (body: unknown, path = 'scores', headers = more) => {
      const answer = await app.request(`/goals/clients-who-may-leave/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });
      return { status: answer.status, body: await json(answer) };
    };
  };
  const answered = (reasons: number) => ({
    score_id: ONE.id,
    run_id: null,
    record_id: 'C-1002',
    at: '2026-12-28T09:12:03.518Z',
    model_version: 1,
    model_tested: true,
    recipe_version: 1,
    data_up_to: '2026-12-28',
    probability: 0.4322,
    band: 'high',
    chances: { 90: 0.4322 },
    starting_point: 0.05,
    value_at_risk: { amount: 518, currency: 'GBP' },
    reasons: ONE.reasons.slice(0, reasons).map(({ fact, label, value }) => ({
      ...{ fact, label, value },
      points: expect.closeTo(10.13 - Number(value), 5),
    })),
    warnings: [],
    took_ms: 26,
  });
  it('that took long is written down for whoever runs the installation, without whose it was', async () => {
    const score = () => new Promise((next) => setTimeout(() => next(ONE), 850));
    await (await asking())({ record_id: 'C-1002' });
    expect(log).toEqual([]);
    await (await asking({}, { single: { score } }))({ record_id: 'C-1002' });
    expect(log).toEqual([{ event: 'answer-slow', route: 'POST /goals/{goal}/scores', ms: expect.any(Number) }]);
  });
  it('is asked for by an ID or with a record, with five reasons or all, and never with a name', async () => {
    const post = await asking();
    expect(await post({ record_id: 'C-1002' })).toEqual({ status: 200, body: answered(5) });
    const sent = { record: { Seats: 12, 'Support Plan': null }, related: { calls: [{ Minutes: 4 }] } };
    expect(await post(sent, 'scores?reasons=all')).toEqual({ status: 200, body: answered(7) });
    expect(asked).toEqual([
      { goal: 'clients-who-may-leave', id: 'C-1002', retry: undefined },
      { goal: 'clients-who-may-leave', sent, retry: undefined },
    ]);
  });
  it('is refused with every field that is wrong', async () => {
    const post = await asking();
    const fields = async (body: unknown, path?: string) => {
      const { status, body: said } = await post(body, path);
      return [status, ...(said.errors ?? []).map((e: { field: string }) => e.field)];
    };
    expect(await fields({})).toEqual([422, 'record_id']);
    expect(await fields({ record_id: 'C-1', record: {} })).toEqual([422, 'record_id']);
    expect(await fields({ record_id: 'C-1', related: {} })).toEqual([422, 'related']);
    expect(await fields({ record_id: 'C-1', colour: 1 }, 'scores?reasons=few')).toEqual([422, 'reasons']);
    expect(await fields({ record_id: 'C-1', colour: 1 })).toEqual([422, 'colour']);
    expect(await fields({ record: { Seats: { many: 1 } } })).toEqual([422, 'record.Seats']);
    expect(await fields([])).toEqual([422, '']);
    expect(await post('{"record_id":')).toMatchObject({ status: 422, body: { detail: 'Send the body as JSON.' } });
    expect(await post('[]')).toMatchObject({ body: { errors: [{ message: 'Send a JSON object.' }] } });
    expect(await fields('{"record":{"Seats":1e999}}')).toEqual([422, 'record.Seats']);
    expect(await fields('{"record":{"Seats":"\\ud83d"}}')).toEqual([422, 'record.Seats']);
    // No database takes these
    for (const id of ['C-\0', 'C-\ud800']) expect(await fields({ record_id: id })).toEqual([422, 'record_id']);
    expect(asked).toEqual([]);
  });
  it('is not worth a long answer when everything is wrong, and has an end', async () => {
    const post = await asking();
    const nested = Array.from({ length: 9000 }, () => ({ Minutes: [] }));
    expect((await post({ record: {}, related: { calls: nested } })).body.errors).toEqual([
      { field: 'related.calls.0.Minutes', message: 'Send text, a number, true, false or null.' },
    ]);
    const unknown = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => ['x'.repeat(300) + i, 1]));
    const { errors } = (await post({ record_id: 'C-1', ...unknown })).body;
    expect([errors.length, errors[0].field.length]).toEqual([50, 200]);
    expect((await post('x'.repeat(1_100_000))).status).toBe(413);
  });
  it('is made for so many at once in a workspace, and then again', async () => {
    const { key } = await make(['scores:write']);
    let go = () => {};
    const held = new Promise<void>((done) => {
      go = done;
    });
    const slow = { ...single, score: () => held.then(() => ONE) } as unknown as typeof single;
    const app = open({ single: slow });
    const post = async () => {
      const headers = { authorization: `Bearer ${key}` };
      return app.request('/goals/any/scores', { method: 'POST', headers, body: '{"record_id":"C-1"}' });
    };
    const refused: Response[] = [];
    const all = Array.from({ length: 23 }, async () => {
      const answer = await post();
      if (answer.status === 429) refused.push(answer);
      return answer.status;
    });
    await expect.poll(() => refused.length, { timeout: 20_000 }).toBe(3);
    expect(refused[0]?.headers.get('retry-after')).toBe('1');
    go();
    expect((await Promise.all(all)).filter((s) => s === 200)).toHaveLength(20);
    expect((await post()).status).toBe(200);
  });
  it('has a fingerprint of the whole request with its Idempotency-Key', async () => {
    const post = await asking({ 'idempotency-key': 'crm C-1002' });
    await post({ record_id: 'C-1002' });
    await post('{ "record_id": "C-1002" }');
    await post({ record_id: 'C-1003' });
    await post({ record_id: 'C-1002' }, 'scores?reasons=all');
    const prints = asked.map(({ retry }) =>
      [retry?.key, retry?.asked].map((p) => Buffer.from(p ?? []).toString('hex')).join(),
    );
    expect(prints[0]).toMatch(/^[0-9a-f]{64},[0-9a-f]{64}$/);
    expect(prints[1]).toBe(prints[0]);
    expect(new Set(prints).size).toBe(3);
    for (const wrong of ['', 'x'.repeat(201), 'é'])
      expect(await post({ record_id: 'C-1002' }, 'scores', { 'idempotency-key': wrong })).toMatchObject({
        status: 422,
        body: { errors: [{ field: 'Idempotency-Key' }] },
      });
  });
  it('can be asked for many together, however large all of it is', async () => {
    const { key } = await make(['scores:write']);
    const app = open();
    const send = async (body: string, more = {}) => {
      const headers = { authorization: `Bearer ${key}`, ...more };
      return (await app.request('/goals/any/batches', { method: 'POST', headers, body })).status;
    };
    const lines = `${JSON.stringify({ record: { note: 'é'.repeat(200) } })}\n`.repeat(10_000);
    expect(await send(lines)).toBe(202);
    expect(sent.at(-1)).toEqual({ text: lines, retry: undefined });
    const again = { 'idempotency-key': 'nightly' };
    expect([await send(lines, again), await send(lines, again), await send(`${lines}\n`, again)]).toEqual([
      202, 202, 202,
    ]);
    const [one, two, other] = sent.slice(-3).map(({ retry }) => Buffer.from(retry?.asked ?? []).toString('hex'));
    expect(two).toBe(one);
    expect(other).not.toBe(one);
    expect(one).toMatch(/^[0-9a-f]{64}$/);
  });
  it('is made for a few lists at once, which take no place of single ones', async () => {
    const { key } = await make(['scores:write']);
    let go = () => {};
    const held = new Promise<void>((done) => {
      go = done;
    });
    const slow = { ...batches, send: () => held.then(() => ({})) } as unknown as typeof batches;
    const app = open({ batches: slow });
    const post = async (what: string, body: string) => {
      const answer = await app.request(`/goals/any/${what}`, {
        ...{ method: 'POST', headers: { authorization: `Bearer ${key}` }, body },
      });
      return [answer.status, answer.headers.get('retry-after')];
    };
    const all = Array.from({ length: 4 }, () => post('batches', '{}'));
    expect(await Promise.race(all)).toEqual([429, '10']);
    expect(await post('scores', '{"record_id":"C-1"}')).toEqual([200, null]);
    go();
    expect((await Promise.all(all)).filter(([status]) => status === 202)).toHaveLength(3);
  });
  it('is the latest one, by an ID that may hold anything', async () => {
    const { key } = await make(['scores:read']);
    const answer = await ask(open(), '/goals/clients-who-may-leave/scores/C%2F10%2002%C3%A9', `Bearer ${key}`);
    const { took_ms: _, ...latest } = answered(5);
    expect(await answer.json()).toEqual({ ...latest, score_id: null, run_id: expect.stringMatching(/^run_/) });
  });
});

describe('versions', () => {
  it('are listed with how they did, and without what somebody wrote about them', async () => {
    const { who, ours, add } = await question(t.db);
    await add('weak', 'retired');
    await add('good', 'live');
    const { key } = await keys.make(who, { name: `Key ${++n}`, can: ['models:read'], days: 30, addresses: [] });
    const read = async (query: string) =>
      json(await ask(open(), `/goals/${ours.goalId}/models?${query}`, `Bearer ${key}`));
    const one = await read('limit=1');
    expect(one).toEqual({
      models: [
        {
          ...{ model_version: 2, stage: 'live', created_at: expect.stringMatching(/Z$/), method: 'boosted_trees' },
          ...{ quality: 'good', low_confidence: false, ranking: 0.781 },
          riskiest_tenth: { rows: 40, found: 12, by_chance: 4 },
        },
      ],
      next_cursor: '2',
    });
    expect(await read('cursor=2')).toMatchObject({ models: [{ model_version: 1 }], next_cursor: null });
    expect((await read('cursor=x')).errors).toMatchObject([{ field: 'cursor' }]);
  });
});

describe('runs and their scores', () => {
  const reading = async (runs: Awaited<ReturnType<typeof twoRuns>>) => {
    const { key } = await keys.make(runs.who, { name: `Key ${++n}`, can: ['scores:read'], days: 30, addresses: [] });
    const app = open();
    return async (path: string) => {
      const answer = await ask(app, `/goals/${path}`, `Bearer ${key}`);
      return { status: answer.status, body: await json(answer) };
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
  it('say when nobody could test the version that made them (FR-183)', async () => {
    const made = await twoRuns(t.db, { quality: 'too_few' });
    const read = await reading(made);
    expect((await read(`${made.goal}/runs`)).body.runs).toMatchObject([
      { model_tested: false },
      { model_tested: false },
    ]);
    expect((await read(`${made.goal}/runs/latest/scores`)).body).toMatchObject({
      model_version: 1,
      model_tested: false,
    });
  });
  it('say who became high risk, without a name, and that they were read is written down', async () => {
    const made = await twoRuns(t.db);
    const read = await reading(made);
    const { body } = await read(`${made.goal}/runs/${made.last}/scores?became_high=true`);
    expect(body).toEqual({
      run_id: made.last,
      model_version: 1,
      model_tested: true,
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
    vi.useFakeTimers({ now: new Date(), toFake: ['Date'] });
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
