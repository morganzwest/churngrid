/** HubSpot as a source: a stand-in for it over TLS, through a real guard and the real reader. */
import { type StandInHubSpot, startHubSpot } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { type HubSpotAccount, type SignIn, syncDue } from '../src/index.ts';
import { everything, fault, settled, somebody, type Workspace } from './start.ts';
import { startTheirs } from './theirs.ts';

const PORTAL = 20260041;
const HOUR = 3600_000;
let there: StandInHubSpot;
let their: Awaited<ReturnType<typeof startTheirs>>;
let who: Workspace;
/** The connection of the workspace, which another package looks after. */
let connected: { account: string; portal: number } | null;
const hubspot: HubSpotAccount = {
  ready: true,
  account: async () => connected,
  lend: async (_, portal) => (connected?.portal === portal ? { access: 'made-up' } : { failed: 'not-connected' }),
};
beforeAll(async () => {
  there = await startHubSpot();
  their = await startTheirs(() => who, [], undefined, there);
  // The same object that the connections and the worker have
  Object.assign(their.s.parts, { hubspot });
});
afterAll(() => Promise.all([their?.stop(), there?.stop()]));
beforeEach(async () => {
  who = await somebody(their.s.t.db);
  connected = { account: 'Harbour demo account', portal: PORTAL };
  there.records.clear();
  there.links.clear();
  there.installs.set(PORTAL, { refresh: 'made-up', access: new Map([['made-up', Date.now() + HOUR]]) });
  Object.assign(there, { fault: undefined, faultAt: '', others: 0 });
});

const form: SignIn = {
  ...{ kind: 'hubspot', host: 'elsewhere.example', port: 1, database: 'another account' },
  ...{ user: '', password: '', authority: '' },
};
const add = async (only: string[]) => {
  const state = await their.connect(form);
  const tables = everything(state).filter((t) => only.includes(t.name ?? ''));
  const { id } = await their.s.sources.add(who, { connection: state.id, name: 'HubSpot', tables });
  return settled(their.s, who, id);
};

it('is looked at, copied, and then asked only for what changed', async () => {
  there.fill(150);
  const state = await their.connect(form);
  expect(state).toMatchObject({ status: 'ready', name: 'HubSpot', problem: null });
  expect(state.found?.can_write).toBe(false);
  expect(state.found?.tables.map((t) => [t.name, t.rows])).toEqual([
    ['Companies', 150],
    ['Deals', 150],
    ['Contacts', 150],
    ['Tickets', 50],
  ]);
  const page = await add(['Companies', 'Deals']);
  expect(page).toMatchObject({
    ...{ kind: 'hubspot', status: 'ok', detail: `Harbour demo account (account ${PORTAL})`, rows: 300 },
    tables: [{ key: 'hs_object_id' }, { key: 'hs_object_id' }],
  });

  there.put('0-2', 1_000_000_007, { city: 'Whitby' });
  there.put('0-2', 1_500_000_000, { name: 'A new one' });
  const after = await their.sync(page.id);
  // Two that changed, and those of the last hour before the last copy
  expect(after).toMatchObject({ rows: 301, same: false });
  expect(after.asked).toBeLessThan(10);
  expect(await their.record(page.id, '1000000007')).toMatchObject([{ city: 'Whitby', client_id: 'C-1008' }]);

  // A record that was deleted leaves no trace, but the number of them no longer adds up
  there.records.delete('0-2/1000000003');
  expect(await their.sync(page.id)).toMatchObject({ rows: 300, same: false });
  expect(await their.record(page.id, '1000000003')).toEqual([]);
});

it('keeps within the limit that all apps of an account share', async () => {
  there.fill(150);
  // One a second is left for us
  there.others = 4;
  const { tables, left_out } = (await their.connect(form)).found ?? {};
  expect(tables?.map((t) => t.rows)).toEqual([150, 150, 150, 50]);
  expect(left_out).toEqual([]);
});

it('says when the workspace is not connected, or to another account', async () => {
  there.fill(3);
  const { id } = await add(['Companies']);
  connected = { account: 'Another', portal: PORTAL + 1 };
  expect(await their.sync(id)).toMatchObject({
    ...{ status: 'failed', problem: { title: 'HubSpot is not connected' }, rows: 3 },
    // It goes on by itself once somebody has connected it again
    dueAt: expect.any(Date),
  });

  // By the clock it tries again by itself, because HubSpot may only have ended the token that a copy was using
  await their.s.t.asAdmin((admin) => admin`update churngrid.sources set due_at = now() where id = ${id}`);
  await syncDue(their.s.parts, new AbortController().signal);
  const now = async () => {
    const { status, problem } = await their.s.sources.one(who, id);
    return [status, problem?.title];
  };
  await expect.poll(now, { timeout: 20_000 }).toEqual(['syncing', 'HubSpot is not connected']);
  connected = { account: 'Harbour demo account', portal: PORTAL };
  await their.s.sources.sync(who, id);
  expect(await settled(their.s, who, id)).toMatchObject({ status: 'ok', problem: null });

  connected = null;
  expect((await their.s.connections.about(who)).hubspot).toEqual({ app: true, connected: null });
  expect(await fault(their.s.connections.start(who, form))).toBe(
    'This workspace is not connected to HubSpot. Connect it first.',
  );
});

it('says what HubSpot would not do', async () => {
  there.fill(3);
  Object.assign(there, { fault: 403, faultAt: '/crm/' });
  expect(await their.connect(form)).toMatchObject({
    problem: { refusal: { title: 'HubSpot does not let ChurnGrid read any records' } },
  });
  there.fault = 401;
  expect(await their.connect(form)).toMatchObject({ problem: { refusal: { title: 'HubSpot is not connected' } } });
});
