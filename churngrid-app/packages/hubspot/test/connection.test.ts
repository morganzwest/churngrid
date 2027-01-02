import { randomBytes } from 'node:crypto';
import { type Fault, HUBSPOT_SCOPES, newId } from '@churngrid/contract';
import { schema, type Tenant } from '@churngrid/db';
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
import { HubSpot, type HubSpotParts } from '../src/index.ts';

const keys = makeTokenKeys();
const ADDRESS = 'https://churngrid.example';
let t: TestDatabase;
let guard: Awaited<ReturnType<typeof startGuard>>;
let there: StandInHubSpot;
let parts: HubSpotParts;
let hubspot: HubSpot;
let harbour: Required<Tenant>;
let portal = 20260040;
beforeAll(async () => {
  [t, guard, there] = await startTogether([startDatabase(), startGuard(keys.publicKey), startHubSpot()]);
  guard.serve(there);
  parts = {
    db: t.db,
    vault: new Vault(new LocalKey(randomBytes(32))),
    outside: new Outside({ guard: guard.address, tokens: new TokenMaker(keys.privateKey), ca: there.ca, wait: 500 }),
    address: ADDRESS,
    app: there.app,
  };
  hubspot = new HubSpot(parts);
});
afterAll(() => Promise.all([t?.stop(), guard?.stop(), there?.stop()]));
beforeEach(async () => {
  await t.asAdmin((admin) => admin`delete from churngrid.hubspot_connections`);
  harbour = await makeTenant(t.db);
  portal++;
  Object.assign(there, { fault: undefined, faultAt: '', replaces: true });
  there.asked.length = 0;
  log.length = 0;
});

/** Goes to HubSpot, approves and comes back, as a browser would. */
const approved = async (tenant = harbour, account = portal) => {
  const back = new URL(there.approve((await hubspot.begin(tenant)).address, account));
  return { code: back.searchParams.get('code') ?? '', state: back.searchParams.get('state') ?? '' };
};
const connect = async (tenant = harbour, account = portal) => hubspot.finish(tenant, await approved(tenant, account));
const why = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (e: Fault) => e.errors?.[0]?.message ?? e.message,
  );
const state = async (tenant = harbour) => (await hubspot.read(tenant)).connection?.state;
const trail = async (tenant = harbour) =>
  (await t.db.withTenant(tenant, (tx) => read(tx))).map((e) => e.text).filter((text) => text.includes('HubSpot'));
/** As if so many minutes had passed for every connection. */
const later = (minutes: number) =>
  t.asAdmin((admin) =>
    admin.unsafe(`update churngrid.hubspot_connections set access_until = access_until - interval '${minutes} minutes',
      renew_at = renew_at - interval '${minutes} minutes'`),
  );
const log: object[] = [];
const renew = () => hubspot.renewDue((entry) => log.push(entry));
const question = (tenant = harbour) => t.db.withTenant(tenant, (tx) => firstQuestion(tx, tenant));

describe('connecting', () => {
  it('asks for the permissions in the list, and comes back to the one address', async () => {
    const { address } = await hubspot.begin(harbour);
    const url = new URL(address);
    expect(url.origin + url.pathname).toBe('https://app.hubspot.com/oauth/authorize');
    expect(url.searchParams.get('scope')?.split(' ')).toEqual(Object.keys(HUBSPOT_SCOPES));
    expect(url.searchParams.get('redirect_uri')).toBe(`${ADDRESS}/hubspot/connected`);
    expect(address).not.toContain(there.app.secret);
  });
  it('keeps the account and seals the tokens', async () => {
    expect(await connect()).toEqual({ account: 'Harbour demo account' });
    expect((await hubspot.read(harbour)).connection).toMatchObject({
      account: 'Harbour demo account',
      portal,
      state: 'working',
    });
    expect(await trail()).toEqual(['HubSpot connected']);
    // Nowhere in the database, in any table
    const token = there.installs.get(portal)?.refresh ?? '';
    const dump = await t.asAdmin(async (admin) => {
      const tables = await admin`select tablename from pg_tables where schemaname = 'churngrid'`;
      const all = [];
      for (const { tablename } of tables) all.push(await admin.unsafe(`select x::text from churngrid.${tablename} x`));
      return JSON.stringify(all);
    });
    expect(dump).toContain(String(portal));
    for (const secret of [token, Buffer.from(token).toString('hex'), 'made-up-access', there.app.secret])
      expect(dump).not.toContain(secret);
  });
  it('takes what comes back once, from the same person, in the same workspace, and not much later', async () => {
    const gone = 'This approval has run out or was used already. Connect HubSpot again.';
    const first = await approved();
    const other = { ...harbour, actor: { ...harbour.actor, id: 'usr_other' } };
    expect(await why(hubspot.finish(other, first))).toBe(gone);
    const tidewell = await makeTenant(t.db, 'Tidewell Payroll');
    expect(await why(hubspot.finish(tidewell, first))).toBe(gone);
    expect(await why(hubspot.finish(harbour, { ...first, state: 'x' }))).toBe(gone);
    expect(await why(hubspot.finish(harbour, first))).toBe('done');
    expect(await why(hubspot.finish(harbour, first))).toBe(gone);
    await hubspot.disconnect(harbour);
    const late = await approved();
    await t.asAdmin((admin) => admin`update churngrid.hubspot_trips set created_at = now() - interval '31 minutes'`);
    expect(await why(hubspot.finish(harbour, late))).toBe(gone);
    const { state } = await approved();
    expect(await why(hubspot.finish(harbour, { state, code: 'made-up' }))).toBe(
      'HubSpot no longer accepts this approval. Connect HubSpot again.',
    );
  });
  it('gives one account to one workspace at a time (FR-132)', async () => {
    const tidewell = await makeTenant(t.db, 'Tidewell Payroll');
    await connect();
    expect(await why(connect(tidewell))).toMatch(/^This HubSpot account is connected to another workspace/);
    expect(await state(tidewell)).toBeUndefined();
    // HubSpot has ended what the first one had. It got what is new, or it would end at the next renewal
    expect(await why(hubspot.properties(harbour, 'companies'))).toBe('done');
    await later(21);
    await renew();
    expect(await state()).toBe('working');
    expect(await why(hubspot.properties(harbour, 'companies'))).toBe('done');
    expect(await why(hubspot.begin(harbour))).toBe('HubSpot is connected already. Disconnect it first.');
    await hubspot.disconnect(harbour);
    expect(await why(connect(tidewell))).toBe('done');
  });
  it('keeps the tokens even when HubSpot does not say what the account is called', async () => {
    const tidewell = await makeTenant(t.db, 'Tidewell Payroll');
    await connect();
    const back = await approved(tidewell);
    Object.assign(there, { fault: 503, faultAt: '/account-info/' });
    expect(await why(hubspot.finish(tidewell, back))).toMatch(/^This HubSpot account is connected to another/);
    await later(21);
    await renew();
    expect(await state()).toBe('working');
    await hubspot.disconnect(harbour);
    expect(await connect(tidewell)).toEqual({ account: 'HubSpot account' });
  });
  it('goes on when somebody approves it in two windows', async () => {
    const colleague = { ...harbour, actor: { ...harbour.actor, id: 'usr_colleague' } };
    const [first, second, third] = [await approved(), await approved(colleague), await approved(harbour)];
    // Only the last trip of a person counts
    expect(await why(hubspot.finish(harbour, first))).toMatch(/^This approval has run out/);
    // At the same moment, so both are past the first look
    const both = await Promise.all([why(hubspot.finish(colleague, second)), why(hubspot.finish(harbour, third))]);
    expect(both.sort()).toEqual(['HubSpot is connected already. Disconnect it first.', 'done']);
    await later(21);
    await renew();
    expect(await state()).toBe('working');
  });
  it('says so when HubSpot is away, and when this installation has no app', async () => {
    const back = await approved();
    there.fault = 503;
    expect(await why(hubspot.finish(harbour, back))).toMatch(/^HubSpot cannot be reached/);
    const none = new HubSpot({ ...parts, app: undefined });
    expect((await none.read(harbour)).app).toBe(false);
    expect(await why(none.begin(harbour))).toBe('This installation of ChurnGrid has no HubSpot app yet.');
    await none.renewDue(() => {});
    const wrong = new HubSpot({ ...parts, app: { ...there.app, secret: 'wrong' } });
    there.fault = undefined;
    expect(await why(wrong.finish(harbour, await approved()))).toMatch(/^HubSpot did not accept ChurnGrid itself/);
  });
});

describe('the tokens', () => {
  it.each([true, false])('are renewed before they end, whether or not HubSpot replaces them (%s)', async (replaces) => {
    there.replaces = replaces;
    await connect();
    const before = await hubspot.access(harbour);
    await renew();
    expect(await hubspot.access(harbour)).toBe(before);
    for (let i = 0; i < 3; i++) {
      await later(21);
      await renew();
    }
    expect(await hubspot.access(harbour)).not.toBe(before);
    expect(await state()).toBe('working');
    // The old ones are not left lying about
    const [left] = await t.asAdmin(
      (admin) =>
        admin`select count(*)::int as n from churngrid.sealed_values where workspace_id = ${harbour.workspaceId}`,
    );
    expect(left?.n).toBe(2);
  });
  it('are kept while HubSpot is away, and renewed once it is back', async () => {
    await connect();
    await later(21);
    for (const fault of [503, 429, 0]) {
      there.fault = fault;
      await renew();
      await later(1);
    }
    expect(await state()).toBe('working');
    await later(10);
    expect(await state()).toBe('waiting');
    expect(await why(hubspot.access(harbour))).toMatch(/^HubSpot cannot be reached/);
    there.fault = undefined;
    await renew();
    expect(await state()).toBe('working');
  });
  it('are renewed for everybody else when those of one cannot be opened', async () => {
    const others = await Promise.all(Array.from({ length: 11 }, () => makeTenant(t.db, 'Tidewell Payroll')));
    for (const [i, one] of others.entries()) await connect(one, portal + 1000 + i);
    await later(5);
    await connect();
    await t.asAdmin(
      (admin) =>
        admin`update churngrid.sealed_values set ciphertext = 'x' where workspace_id = any(${others.map((o) => o.workspaceId)})`,
    );
    await later(21);
    await renew();
    expect(log).toHaveLength(11);
    expect(log[0]).toMatchObject({ event: 'hubspot-not-renewed', error: 'CannotOpen' });
    await later(1);
    expect(await why(hubspot.access(harbour))).toBe('done');
    // Such a connection can still be given up
    expect(await hubspot.disconnect(others[0] as typeof harbour)).toEqual({ removed: false });
  });
  it('are lent for as long as a copy of a source may take, and then renewed first (FR-130)', async () => {
    await connect();
    const lend = (account = portal) => hubspot.lend(harbour, account);
    const asks = () => there.asked.filter((path) => path.endsWith('/token')).length;
    const first = await lend();
    expect(there.installs.get(portal)?.access.has('access' in first ? first.access : '')).toBe(true);
    expect(await lend()).toEqual(first);
    expect(asks()).toBe(1);
    expect(await lend(portal + 1)).toEqual({ failed: 'not-connected' });

    // Good for 25 minutes yet, but not for longer. Many ask at once, and HubSpot is asked once
    await later(5);
    const all = await Promise.all([lend(), lend(), lend()]);
    expect(all[0]).not.toEqual(first);
    expect(all).toEqual([all[0], all[0], all[0]]);
    expect(asks()).toBe(2);

    // Less than a minute before the worker would do it
    await later(19.3);
    expect(await lend()).not.toEqual(all[0]);
    expect(asks()).toBe(3);

    await later(5);
    there.fault = 500;
    expect(await lend()).toEqual({ failed: 'busy' });
    there.fault = undefined;
    await later(1);
    expect(await lend()).toMatchObject({ access: expect.any(String) });
    await later(5);
    there.remove(portal);
    expect(await lend()).toEqual({ failed: 'not-connected' });
    expect(await state()).toBe('ended');
    // It was not whoever wanted the copy
    const [ended] = await t.db.withTenant(harbour, (tx) => read(tx, {}, 1));
    expect(ended).toMatchObject({ type: 'hubspot.changed', actor: { kind: 'system' } });
  });
  it('are kept when it is our own secret that is wrong', async () => {
    await connect();
    await later(21);
    await new HubSpot({ ...parts, app: { ...there.app, secret: 'wrong' } }).renewDue(() => {});
    await later(1);
    await renew();
    expect(await state()).toBe('working');
  });
});

describe('the end', () => {
  it('is noticed when the app is removed in HubSpot (FR-138)', async () => {
    await connect();
    there.remove(portal);
    await later(21);
    await renew();
    expect(await state()).toBe('ended');
    expect(await trail()).toEqual([
      'HubSpot connection ended, because HubSpot no longer accepts it. Tokens deleted',
      'HubSpot connected',
    ]);
    const sealed = await t.asAdmin(
      (admin) => admin`select 1 from churngrid.sealed_values where workspace_id = ${harbour.workspaceId}`,
    );
    expect(sealed).toHaveLength(0);
    // Asked no more, and free for a new start here or elsewhere
    there.asked.length = 0;
    await later(60);
    await renew();
    expect(there.asked).toEqual([]);
    await connect();
    expect(await state()).toBe('working');
  });
  it('deletes the tokens and takes the app out of HubSpot when somebody disconnects', async () => {
    await connect();
    expect(await hubspot.disconnect(harbour)).toEqual({ removed: true });
    expect(there.installs.has(portal)).toBe(false);
    expect(await state()).toBeUndefined();
    expect((await trail())[0]).toBe('HubSpot disconnected, tokens deleted');
    expect(await hubspot.disconnect(harbour)).toEqual({ removed: true });
    expect(await trail()).toHaveLength(2);
  });
  it('comes here even when HubSpot is away, and says that the app is still there', async () => {
    await connect();
    there.fault = 503;
    expect(await hubspot.disconnect(harbour)).toEqual({ removed: false });
    expect(await state()).toBeUndefined();
    const sealed = await t.asAdmin(
      (admin) => admin`select 1 from churngrid.sealed_values where workspace_id = ${harbour.workspaceId}`,
    );
    expect(sealed).toHaveLength(0);
  });
  it('says that the app is gone when it was removed there first', async () => {
    await connect();
    there.remove(portal);
    expect(await hubspot.disconnect(harbour)).toEqual({ removed: true });
  });
  it('is noticed within a minute once HubSpot refuses something', async () => {
    await connect();
    there.remove(portal);
    expect(await why(hubspot.properties(harbour, 'companies'))).toMatch(
      /Disconnect HubSpot here, and connect it again/,
    );
    await renew();
    expect(await state()).toBe('ended');
  });
  it('works with an access token that has run out', async () => {
    await connect();
    await later(60);
    expect(await hubspot.disconnect(harbour)).toEqual({ removed: true });
    expect(there.installs.has(portal)).toBe(false);
  });
});

describe('which record answers which question', () => {
  it('offers the properties that can hold an ID', async () => {
    await connect();
    const found = await hubspot.properties(harbour, 'companies');
    expect(found).toContainEqual({ name: 'client_id', label: 'Client ID' });
    expect(found.map((p) => p.name)).not.toContain('hs_internal_note');
    expect(found.map((p) => p.name)).not.toContain('createdate');
  });
  it('is saved, changed and removed, and survives disconnecting', async () => {
    const goal = await question();
    const form = { record: 'companies', goal, property: 'client_id' } as const;
    expect(await why(hubspot.setMap(harbour, form))).toBe('HubSpot is not connected. Connect it first.');
    await connect();
    await hubspot.setMap(harbour, form);
    await hubspot.setMap(harbour, { ...form, property: 'accounts_ref' });
    await hubspot.disconnect(harbour);
    expect((await hubspot.read(harbour)).maps).toEqual([{ ...form, property: 'accounts_ref' }]);
    await hubspot.dropMap(harbour, 'companies');
    await hubspot.dropMap(harbour, 'companies');
    expect((await hubspot.read(harbour)).maps).toEqual([]);
    expect(await trail()).toEqual([
      'Companies in HubSpot no longer answer a question',
      'HubSpot disconnected, tokens deleted',
      'Companies in HubSpot answer a question, found by accounts_ref',
      'Companies in HubSpot answer a question, found by client_id',
      'HubSpot connected',
    ]);
  });
  it('says which version of a question is live', async () => {
    const goal = await question();
    const live = async () => (await hubspot.read(harbour)).goals.find((g) => g.id === goal)?.live;
    expect(await live()).toBeNull();
    const { orgId, workspaceId } = harbour;
    const [dataset, version] = [newId('dataset'), newId('modelVersion')];
    await t.db.withTenant(harbour, async (tx) => {
      const place = { orgId, workspaceId, goalId: goal };
      const numbers = { questionNumber: 1, mapNumber: 1, recipeNumber: 1 };
      await tx.insert(schema.datasets).values({ id: dataset, ...place, ...numbers, copies: [], result: {} });
      const made = {
        datasetId: dataset,
        number: 7,
        note: '',
        result: { methods: [{ quality: 'good' }] },
        person: 'usr_a',
      };
      await tx.insert(schema.modelVersions).values({ id: version, ...place, ...made, stage: 'live' });
    });
    expect(await live()).toBe(7);
  });
  it('takes only a property that is there and a question of this workspace', async () => {
    await connect();
    const goal = await question();
    const tidewell = await makeTenant(t.db, 'Tidewell Payroll');
    const theirs = await question(tidewell);
    const save = (more: object) =>
      why(hubspot.setMap(harbour, { record: 'companies', goal, property: 'client_id', ...more }));
    expect(await save({ property: '' })).toBe('Choose a property.');
    expect(await save({ property: 'clientid' })).toMatch(/^Companies in HubSpot have no such property/);
    expect(await save({ goal: theirs })).toBe('Choose a question.');
    expect((await hubspot.read(tidewell)).maps).toEqual([]);
  });
});
