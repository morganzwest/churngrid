import { randomBytes } from 'node:crypto';
import type { Fault, HubSpotScore } from '@churngrid/contract';
import { schema, sql, type Tenant } from '@churngrid/db';
import { Outside } from '@churngrid/egress';
import { read } from '@churngrid/ledger';
import { firstQuestion } from '@churngrid/settings';
import {
  makeTenant,
  type StandInHubSpot,
  startDatabase,
  startGuard,
  startHubSpot,
  startTogether,
  type TestDatabase,
} from '@churngrid/testing';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { LocalKey, Vault } from '@churngrid/vault';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isGenuine } from '../src/genuine.ts';
import { Evaluations, HubSpot, type HubSpotParts, type ScoreOne } from '../src/index.ts';

const keys = makeTokenKeys();
const ADDRESS = 'https://churngrid.example';
const EVALUATE = `${ADDRESS}/api/hubspot/evaluate`;
const SCORE: HubSpotScore = {
  id: 'run_1',
  chance: 0.61234,
  band: 'high',
  reason: 'Months left: 1',
  value: 4100.4,
  version: 3,
  tested: false,
};
let t: TestDatabase;
let guard: Awaited<ReturnType<typeof startGuard>>;
let there: StandInHubSpot;
let hubspot: HubSpot;
let evaluations: Evaluations;
let harbour: Required<Tenant>;
let goal: string;
let portal = 20270040;
/** What was scored, and how that goes. */
const scored: string[] = [];
let how: ScoreOne;
let erased = '';
const log: object[] = [];
beforeAll(async () => {
  [t, guard, there] = await startTogether([startDatabase(), startGuard(keys.publicKey), startHubSpot()]);
  guard.serve(there);
  const parts: HubSpotParts = {
    db: t.db,
    vault: new Vault(new LocalKey(randomBytes(32))),
    outside: new Outside({ guard: guard.address, tokens: new TokenMaker(keys.privateKey), ca: there.ca, wait: 500 }),
    address: ADDRESS,
    app: there.app,
  };
  hubspot = new HubSpot(parts);
  evaluations = new Evaluations(
    parts,
    hubspot,
    (tenant, asked) => {
      scored.push(asked.record);
      return how(tenant, asked);
    },
    async (_, __, { record }) => record === erased,
  );
});
afterAll(() => Promise.all([t?.stop(), guard?.stop(), there?.stop()]));
beforeEach(async () => {
  await t.asAdmin((admin) => admin`delete from churngrid.hubspot_calls`);
  await t.asAdmin((admin) => admin`delete from churngrid.hubspot_connections`);
  portal++;
  Object.assign(there, { fault: undefined, faultAt: '', replaces: true });
  for (const kept of [there.records, there.added, there.waiting]) kept.clear();
  there.asked.length = scored.length = log.length = 0;
  how = async () => SCORE;
  erased = '';
  harbour = await makeTenant(t.db);
  goal = await connect(harbour, portal);
  there.records.set('0-2/301', { name: 'Made-up Mills', client_id: 'C-17' });
});

async function connect(tenant: Required<Tenant>, account: number, property = 'client_id'): Promise<string> {
  const back = new URL(there.approve((await hubspot.begin(tenant)).address, account));
  await hubspot.finish(tenant, {
    code: back.searchParams.get('code') ?? '',
    state: back.searchParams.get('state') ?? '',
  });
  const id = await t.db.withTenant(tenant, (tx) => firstQuestion(tx, tenant));
  await hubspot.setMap(tenant, { record: 'companies', goal: id, property });
  return id;
}
let step = 0;
const asked = (more: object = {}) => ({
  callbackId: `ap-${portal}-${++step}-1-0`,
  origin: { portalId: portal, actionDefinitionId: 1, actionDefinitionVersion: 1 },
  context: { source: 'WORKFLOWS', workflowId: 55 },
  object: { objectId: 301, objectType: 'COMPANY' },
  inputFields: { question: goal },
  ...more,
});
const say = (entry: object) => log.push(entry);
const evaluate = (request: object) => evaluations.evaluate(request, say);
const finish = () => evaluations.finishDue(say);
const ANSWER = {
  outputFields: {
    churngrid_chance: 61.23,
    churngrid_risk: 'high',
    churngrid_main_reason: 'Months left: 1',
    churngrid_value_at_risk: 4100,
    churngrid_model_version: 3,
    churngrid_model_tested: 'no',
    churngrid_score_id: 'run_1',
    hs_execution_state: 'SUCCESS',
  },
};
const NONE = { outputFields: { churngrid_risk: '', hs_execution_state: 'FAIL_CONTINUE' } };
const LATER = { outputFields: { hs_execution_state: 'BLOCK', hs_expiration_duration: 'PT1H' } };
const recent = async () => (await evaluations.recent(harbour))[0];
/** As if so many minutes had passed for every request. */
const later = (minutes: number) =>
  t.asAdmin((admin) =>
    admin.unsafe(`update churngrid.hubspot_calls set at = at - interval '${minutes} minutes',
      run_at = run_at - interval '${minutes} minutes'`),
  );

describe('a request', () => {
  const body = JSON.stringify({ callbackId: 'ap-1' });
  const genuine = (headers: Record<string, string>, more: object = {}) =>
    isGenuine({ method: 'POST', url: EVALUATE, body, header: (n) => headers[n], ...more }, there.app.secret);
  it('is genuine with either signature', () => {
    expect(genuine(there.signed(EVALUATE, body))).toBe(true);
    expect(genuine(there.signed(EVALUATE, body, { version: 3 }))).toBe(true);
  });
  // Worked out by hand with `openssl`, so that a mistake cannot be on both sides
  it('has the signature that HubSpot describes', () => {
    const header = (n: string) =>
      n === 'x-hubspot-signature' ? '21a5b556177947a9d6b958356cc0371c21ee46645e5dbbd0d1fcca761448e59e' : undefined;
    const url = 'https://churngrid.example/api/hubspot/evaluate';
    expect(isGenuine({ method: 'POST', url, body: '{"a":1}', header }, 'secret')).toBe(true);
  });
  it('is refused when it is forged, altered, old or not signed', () => {
    expect(genuine({})).toBe(false);
    expect(genuine(there.signed(EVALUATE, body, { secret: 'another' }))).toBe(false);
    expect(genuine(there.signed(EVALUATE, body), { body: `${body} ` })).toBe(false);
    expect(genuine(there.signed(EVALUATE, body), { url: `${EVALUATE}?a` })).toBe(false);
    for (const minutes of [-6, 6]) {
      const at = Date.now() + minutes * 60_000;
      expect(genuine(there.signed(EVALUATE, body, { version: 3, at }))).toBe(false);
    }
  });
  it('is not let in by version 2 when its version 3 is wrong', () => {
    const both = { ...there.signed(EVALUATE, body), 'x-hubspot-signature-v3': 'AAAA' };
    expect(genuine(both)).toBe(false);
    expect(genuine({ ...both, 'x-hubspot-request-timestamp': String(Date.now()) })).toBe(false);
  });
});

describe('an evaluation', () => {
  it('reads the ID in HubSpot, scores the record and answers', async () => {
    expect(await evaluate(asked())).toEqual(ANSWER);
    expect(scored).toEqual(['C-17']);
    expect(await recent()).toMatchObject({ record: 'companies', object: '301', id: 'C-17', goal, answer: SCORE });
    const trail = await t.db.withTenant(harbour, (tx) => read(tx));
    expect(trail.find((e) => e.type === 'score.single')).toMatchObject({ goal, ref: 'run_1' });
  });
  it('asks HubSpot nothing when its own ID is the one', async () => {
    await hubspot.setMap(harbour, { record: 'companies', goal, property: 'hs_object_id' });
    there.asked.length = 0;
    expect(await evaluate(asked())).toEqual(ANSWER);
    expect(scored).toEqual(['301']);
    expect(there.asked).toEqual([]);
  });
  it('keeps nothing about a record that was erased while it was scored', async () => {
    how = async () => {
      erased = 'C-17';
      return SCORE;
    };
    const request = asked();
    expect(await evaluate(request)).toEqual(NONE);
    // What is kept for a repeat says nothing about anybody, and the page does not list it
    expect(await recent()).toBeUndefined();
    const [kept] = await t.asAdmin(
      (admin) => admin`select record_id, object_id, answer, problem from churngrid.hubspot_calls`,
    );
    const problem = 'This record was erased in ChurnGrid.';
    expect(kept).toEqual({ record_id: null, object_id: null, answer: null, problem });
    expect(await evaluate(request)).toEqual(NONE);
    expect(scored).toHaveLength(1);
  });
  it('gives a repeat the same answer for four days without scoring again, and refuses it after that', async () => {
    const request = asked();
    await evaluate(request);
    how = async () => ({ ...SCORE, chance: 0.1 });
    await later(4 * 24 * 60 - 1);
    expect(await evaluate(request)).toEqual(ANSWER);
    await later(2);
    await expect(evaluate(request)).rejects.toThrow('answered long ago');
    await evaluations.tidy();
    await expect(evaluate(request)).rejects.toThrow('answered long ago');
    expect(scored).toHaveLength(1);
    expect(await recent()).toBeUndefined();
  });
  it('scores once when the same request comes twice at one moment', async () => {
    const request = asked();
    const answers = await Promise.all([evaluate(request), evaluate(request)]);
    expect(scored).toHaveLength(1);
    expect(answers).toContainEqual(ANSWER);
  });
  it('lets the workflow carry on without a score, and says why here', async () => {
    const why = async (more: object) => {
      expect(await evaluate(asked(more))).toEqual(NONE);
      return (await recent())?.problem;
    };
    const object = (objectId: number, objectType = 'COMPANY') => ({ object: { objectId, objectType } });
    expect(await why(object(999))).toBe('This company is not in HubSpot any more.');
    there.records.set('0-2/302', { client_id: null });
    expect(await why(object(302))).toBe(
      'This company has no value in client_id. Add one in HubSpot, then send it again.',
    );
    expect(await why(object(301, 'DEAL'))).toMatch('Deals do not answer a question here.');
    expect(await why(object(301, 'INVOICE'))).toMatch('tickets only');
    expect(await why({ inputFields: { question: 'gol_other' } })).toMatch('answer another question here now');
    how = async () => ({ problem: 'No version is live for this question.' });
    expect(await why({})).toBe('No version is live for this question.');
  });
  it('is about the workspace of the account, and after disconnecting about none', async () => {
    const other = await makeTenant(t.db);
    const theirs = await connect(other, portal + 1000);
    // Their question named with our account finds nothing
    expect(await evaluate(asked({ inputFields: { question: theirs } }))).toEqual(NONE);
    expect(scored).toEqual([]);
    expect(await evaluations.recent(other)).toEqual([]);
    await hubspot.disconnect(harbour);
    expect(await evaluate(asked())).toEqual(NONE);
    expect(scored).toEqual([]);
  });
  it('is about none while the workspace is being deleted', async () => {
    const { orgId, workspaceId } = harbour;
    await t.db.withTenant(harbour, (tx) =>
      tx.execute(sql`insert into churngrid.deletions (org_id, workspace_id, person)
        values (${orgId}, ${workspaceId}, 'usr_test')`),
    );
    expect(await evaluate(asked())).toEqual(NONE);
    expect(scored).toEqual([]);
    await t.db.withTenant(harbour, (tx) => tx.delete(schema.deletions));
    expect(await evaluate(asked())).toEqual(ANSWER);
  });
  it('is not answered in another workspace once the account has moved there', async () => {
    const request = asked();
    await evaluate(request);
    await hubspot.disconnect(harbour);
    const other = await makeTenant(t.db);
    await connect(other, portal);
    await expect(evaluate(request)).rejects.toThrow('answered long ago');
    expect(scored).toHaveLength(1);
  });
  it('is refused when it makes no sense', async () => {
    const kind = (e: Fault) => e.kind;
    for (const wrong of [
      undefined,
      {},
      asked({ callbackId: '' }),
      asked({ callbackId: '..' }),
      asked({ object: { objectId: '../1', objectType: 'X' } }),
    ])
      expect(await evaluate(wrong as object).catch(kind)).toBe('the-form-has-problems');
  });
});

describe('an answer that takes longer', () => {
  /** Scoring goes on until it is let go. */
  const slow = () => {
    let go = () => {};
    const held = new Promise<void>((done) => {
      go = done;
    });
    how = async () => {
      await held;
      return SCORE;
    };
    return () => go();
  };
  it('makes HubSpot wait for an hour at most, and is sent when it is there', async () => {
    const go = slow();
    const request = asked();
    there.waiting.set(request.callbackId, undefined);
    const began = Date.now();
    expect(await evaluate(request)).toEqual(LATER);
    expect(Date.now() - began).toBeLessThan(3000);
    // Whoever is at work on it is left alone, and a repeat waits as well
    await finish();
    expect(await evaluate(request)).toEqual(LATER);
    go();
    await expect.poll(async () => (await recent())?.answer).toEqual(SCORE);
    // Not before HubSpot has heard that it should wait
    await finish();
    expect(there.waiting.get(request.callbackId)).toBeUndefined();
    await later(1);
    await finish();
    expect(there.waiting.get(request.callbackId)).toEqual(ANSWER);
    await finish();
    expect(there.asked.filter((a) => a.includes('/callbacks/'))).toHaveLength(1);
    expect(scored).toHaveLength(1);
  });
  it('is worked out by the worker when HubSpot or this process was away', async () => {
    there.fault = 503;
    const request = asked();
    there.waiting.set(request.callbackId, undefined);
    expect(await evaluate(request)).toEqual(LATER);
    there.fault = undefined;
    await finish();
    expect(there.waiting.get(request.callbackId)).toBeUndefined();
    await later(2);
    await finish();
    expect(there.waiting.get(request.callbackId)).toEqual(ANSWER);
  });
  it('is called back again when HubSpot did not take it, and given up after an hour', async () => {
    const go = slow();
    const request = asked();
    there.waiting.set(request.callbackId, undefined);
    await evaluate(request);
    go();
    await expect.poll(async () => (await recent())?.answer).toEqual(SCORE);
    Object.assign(there, { fault: 429, faultAt: '/callbacks/' });
    await later(1);
    await finish();
    expect(log).toContainEqual(expect.objectContaining({ event: 'hubspot-call-failed', error: 'HubSpot: busy' }));
    await later(56);
    there.fault = undefined;
    there.asked.length = 0;
    await finish();
    expect(there.asked).toEqual([]);
    expect(await recent()).toMatchObject({ answer: SCORE, missed: 'answer' });
  });
  it('leaves the rest of a large workflow to the worker, which takes it up at once', async () => {
    const go = slow();
    const all = Array.from({ length: 12 }, () => asked());
    for (const { callbackId } of all) there.waiting.set(callbackId, undefined);
    // All at one moment, and five of one account at most are scored while HubSpot waits
    const answers = await Promise.all(all.map(evaluate));
    expect(answers).toEqual(all.map(() => LATER));
    expect(scored).toHaveLength(5);
    go();
    await expect.poll(async () => (await evaluations.recent(harbour)).filter((c) => c.answer).length).toBe(5);
    // Less than the time that somebody at work is left alone for
    await t.asAdmin((admin) => admin`update churngrid.hubspot_calls set run_at = run_at - interval '6 seconds'`);
    // Five in each run, so that others have their turn
    for (let run = 0; run < 3; run++) await finish();
    expect([...there.waiting.values()]).toEqual(all.map(() => ANSWER));
  });
  it('does not call back before a repeat has heard that it should wait', async () => {
    there.fault = 503;
    const request = asked();
    there.waiting.set(request.callbackId, undefined);
    await evaluate(request);
    // As if the first answer had been lost on its way
    await later(2);
    there.fault = undefined;
    const go = slow();
    const work = finish();
    await expect.poll(() => scored.length).toBe(1);
    expect(await evaluate(request)).toEqual(LATER);
    go();
    await work;
    expect(there.waiting.get(request.callbackId)).toBeUndefined();
    await later(1);
    await finish();
    expect(there.waiting.get(request.callbackId)).toEqual(ANSWER);
  });
  it('is still worked out when HubSpot asks again long after this process had stopped', async () => {
    there.fault = 503;
    const [first, second] = [asked(), asked()];
    for (const request of [first, second]) {
      there.waiting.set(request.callbackId, undefined);
      await evaluate(request);
    }
    // It stopped before it could say anything
    await t.asAdmin((admin) => admin`update churngrid.hubspot_calls set waiting = false`);
    await later(70);
    there.fault = undefined;
    // HubSpot asks before the worker is back
    expect(await evaluate(first)).toEqual(LATER);
    await finish();
    expect(there.waiting.get(first.callbackId)).toBeUndefined();
    await later(1);
    await finish();
    expect(there.waiting.get(first.callbackId)).toEqual(ANSWER);
    // And after that
    expect(await evaluate(second)).toEqual(ANSWER);
  });
  it('says so when the workflow did not wait for it, until it asks again', async () => {
    there.fault = 503;
    const request = asked();
    await evaluate(request);
    there.fault = undefined;
    await later(2);
    await finish();
    expect(await recent()).toMatchObject({ answer: SCORE, missed: 'answer' });
    expect(log).toHaveLength(1);
    expect(await evaluate(request)).toEqual(ANSWER);
    expect(await recent()).toMatchObject({ answer: SCORE, missed: null });
  });
  it('is scored at once for twenty records at most, whoever sent them', async () => {
    const go = slow();
    const all = await Promise.all(
      Array.from({ length: 5 }, async (_, i) => {
        const mine = portal + 2000 + 100 * i;
        const question = await connect(await makeTenant(t.db), mine);
        return Array.from({ length: 5 }, () => asked({ origin: { portalId: mine }, inputFields: { question } }));
      }),
    );
    expect(await Promise.all(all.flat().map(evaluate))).toEqual(all.flat().map(() => LATER));
    expect(scored).toHaveLength(20);
    go();
  });
  it('says so when there was none within an hour', async () => {
    there.fault = 503;
    await evaluate(asked());
    await later(56);
    await finish();
    expect(await recent()).toMatchObject({ answer: null, problem: expect.stringMatching('within an hour') });
  });
});

describe('saving scores on the records', () => {
  const properties = () => there.records.get('0-2/301');
  it('happens only when somebody turned it on, and makes its own properties first', async () => {
    await evaluate(asked());
    await later(1);
    await finish();
    expect(properties()).toEqual({ name: 'Made-up Mills', client_id: 'C-17' });
    await hubspot.setSave(harbour, true);
    expect((await hubspot.read(harbour)).connection?.save).toBe(true);
    there.asked.length = 0;
    await Promise.all([evaluate(asked()), evaluate(asked()), evaluate(asked())]);
    await later(1);
    await finish();
    const { hs_execution_state: _, ...fields } = ANSWER.outputFields;
    expect(properties()).toEqual({
      name: 'Made-up Mills',
      client_id: 'C-17',
      ...fields,
      hs_lastmodifieddate: expect.any(String),
    });
    expect(there.added.get('0-2')?.map((p) => p.name)).toEqual(Object.keys(fields));
    // Once, although several found that they were missing
    expect(there.asked.filter((a) => a.endsWith('/groups'))).toHaveLength(1);
    // The second time they are there
    there.asked.length = 0;
    await evaluate(asked());
    await later(1);
    await finish();
    expect(there.asked.filter((a) => a.startsWith('POST'))).toEqual([]);
  });
  it.each([403, 409])('happens even when HubSpot answers the workflow with %i', async (fault) => {
    await hubspot.setSave(harbour, true);
    const request = asked();
    await evaluate(request);
    await t.asAdmin((admin) => admin`update churngrid.hubspot_calls set waiting = true`);
    Object.assign(there, { fault, faultAt: '/callbacks/' });
    await later(1);
    await finish();
    expect(properties()).toMatchObject({ churngrid_risk: 'high' });
  });
  it('is not done any more once somebody has turned it off', async () => {
    await hubspot.setSave(harbour, true);
    await evaluate(asked());
    await hubspot.setSave(harbour, false);
    await later(1);
    await finish();
    expect(properties()).toEqual({ name: 'Made-up Mills', client_id: 'C-17' });
  });
  it('says so on the page when HubSpot refuses', async () => {
    await hubspot.setSave(harbour, true);
    await evaluate(asked());
    Object.assign(there, { fault: 400, faultAt: '/crm/' });
    await later(1);
    await finish();
    expect(await recent()).toMatchObject({ answer: SCORE, missed: 'save' });
    expect(log).toContainEqual(expect.objectContaining({ error: 'HubSpot: refused' }));
  });
  it('is given up for a record that was deleted', async () => {
    await hubspot.setSave(harbour, true);
    await evaluate(asked());
    there.records.clear();
    await later(1);
    await finish();
    there.asked.length = 0;
    await later(2);
    await finish();
    expect(there.asked).toEqual([]);
    expect(log).toEqual([]);
  });
});

it('never does in one HubSpot account what another one asked for', async () => {
  await hubspot.setSave(harbour, true);
  const answered = asked();
  await evaluate(answered);
  there.fault = 503;
  await evaluate(asked());
  there.fault = undefined;
  await expect(hubspot.access(harbour, portal + 1000)).rejects.toThrow();
  // The same number is somebody else over there
  await hubspot.disconnect(harbour);
  await connect(harbour, portal + 1000);
  await hubspot.setSave(harbour, true);
  there.asked.length = 0;
  await later(2);
  await finish();
  expect(there.asked).toEqual([]);
  expect(scored).toEqual(['C-17']);
  expect(await evaluations.recent(harbour)).toMatchObject([
    { answer: null, problem: 'HubSpot was disconnected before there was an answer.' },
    { answer: SCORE, missed: 'save' },
  ]);
});

it('offers the question that a record type answers', async () => {
  const origin = { portalId: portal };
  const { options } = await evaluations.questions({ origin, objectTypeId: '0-2' });
  expect(options).toEqual([{ label: expect.any(String), value: goal }]);
  expect((await evaluations.questions({ origin, objectTypeId: '0-3' })).options).toEqual([]);
  expect((await evaluations.questions({ origin: { portalId: 1 } })).options).toEqual([]);
});
