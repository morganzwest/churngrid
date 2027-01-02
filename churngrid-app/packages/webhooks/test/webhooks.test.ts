import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Fault, GENUINE, newId, WEBHOOK_EVENTS, type WebhookEvent } from '@churngrid/contract';
import { schema, sql, type Tenant } from '@churngrid/db';
import { Outside } from '@churngrid/egress';
import { append, read } from '@churngrid/ledger';
import { Notifications } from '@churngrid/notifications';
import {
  makeMember,
  makeTenant,
  startDatabase,
  startGuard,
  startReceiver,
  startTogether,
  type TestDatabase,
} from '@churngrid/testing';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { LocalKey, Vault } from '@churngrid/vault';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { emit, type SendParts, sealAddresses, sendDue, tidy, Webhooks } from '../src/index.ts';

const HOST = 'hooks.harbour.example';
const URL_ = `https://${HOST}:8443/churngrid?team=7`;
const PRIVATE =
  'This address is in a private network, where ChurnGrid does not go. Use one that can be reached from the internet.';
const PUBLIC = '93.184.216.34';
const tokens = makeTokenKeys();
let t: TestDatabase;
let guard: Awaited<ReturnType<typeof startGuard>>;
let receiver: Awaited<ReturnType<typeof startReceiver>>;
let hooks: Webhooks;
let parts: SendParts;
let harbour: Required<Tenant>;
const log: object[] = [];
beforeAll(async () => {
  [t, guard, receiver] = await startTogether([startDatabase(), startGuard(tokens.publicKey), startReceiver(HOST)]);
  guard.open(receiver.port, 8443);
  const vault = new Vault(new LocalKey(randomBytes(32)));
  const outside = new Outside({
    guard: guard.address,
    tokens: new TokenMaker(tokens.privateKey),
    ca: receiver.ca,
    wait: 1000,
  });
  parts = { db: t.db, vault, outside, log: (entry) => log.push(entry) };
  hooks = new Webhooks(parts);
});
afterAll(async () => {
  await Promise.all([t?.stop(), guard?.stop(), receiver?.stop()]);
});
beforeEach(async () => {
  // What an earlier test left waiting would be sent in this one
  await t.asAdmin((admin) => admin`delete from churngrid.webhooks`);
  harbour = await makeTenant(t.db);
  guard.names[HOST] = [PUBLIC];
  receiver.received.length = 0;
  receiver.answer = () => 200;
  log.length = 0;
});
const add = (tenant = harbour, events: WebhookEvent[] = ['source.drift'], url = URL_) =>
  hooks.add(tenant, { url, events });
const happens = (tenant = harbour, source = 'Clients') =>
  t.db.withTenant(tenant, (tx) =>
    emit(tx, tenant, { type: 'source.drift', goal: null, data: { source_id: newId('source'), source } }),
  );
/** Moves everything about the calls back, as if so many minutes had passed, and sends what is due. */
const later = async (minutes: number, by = parts) => {
  const past = `- interval '${minutes} minutes'`;
  await t.asAdmin((admin) =>
    admin.unsafe(`update churngrid.webhook_calls set created_at = created_at ${past}, run_at = run_at ${past};
      update churngrid.webhooks set hold_until = hold_until ${past}`),
  );
  await sendDue(by);
};
const outsideOf = (address: string, key: string) => new Outside({ guard: address, tokens: new TokenMaker(key) });
const fault = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (e: Fault) => e.errors[0]?.message ?? e.kind,
  );
const trail = async () => (await t.db.withTenant(harbour, (tx) => read(tx))).map((e) => `${e.type}: ${e.text}`);
const sources = () => receiver.received.map((r) => JSON.parse(r.body).data.source);

describe('a call', () => {
  it('says what happened, once, to those who asked', async () => {
    await add();
    await add(harbour, ['model.live'], `https://${HOST}:8443/other`);
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    await add(other, ['source.drift'], `https://${HOST}:8443/tidewell`);
    await happens();
    await sendDue(parts);
    await sendDue(parts);
    expect(receiver.received).toHaveLength(1);
    const [{ path, headers, body }] = receiver.received as [(typeof receiver.received)[0]];
    expect(path).toBe('/churngrid?team=7');
    expect(headers).toMatchObject({ 'content-type': 'application/json', 'churngrid-event': 'source.drift' });
    expect(JSON.parse(body)).toEqual({
      id: expect.stringMatching(/^evt_/),
      type: 'source.drift',
      at: expect.stringMatching(/Z$/),
      workspace: harbour.workspaceId,
      goal: null,
      data: { source_id: expect.stringMatching(/^src_/), source: 'Clients' },
    });
    // Once it has arrived, ChurnGrid does not keep what it said
    const rows = await t.asAdmin((admin) => admin`select status, body from churngrid.webhook_calls`);
    expect(rows.map((r) => ({ ...r }))).toEqual([{ status: 'sent', body: null }]);
  });
  it('is not made for something that was undone', async () => {
    await add();
    await t.db
      .withTenant(harbour, async (tx) => {
        await emit(tx, harbour, { type: 'model.live', goal: 'x', data: { model_version: 1, model_tested: true } });
        await emit(tx, harbour, { type: 'source.drift', goal: null, data: { source_id: 'src_1', source: 'x' } });
        throw new Error('undone');
      })
      .catch(() => {});
    await sendDue(parts);
    expect(receiver.received).toEqual([]);
  });
  it('is signed in a way that both samples of the Guide can check', async () => {
    const { secret } = await add();
    expect(secret).toMatch(/^whsec_[\w-]{43}$/);
    await happens(harbour, 'Kunden und Verträge');
    await sendDue(parts);
    const [got] = receiver.received;
    if (!got) throw new Error('Nothing arrived');
    const old = { ...got.headers, 'churngrid-timestamp': String(Math.floor(Date.now() / 1000) - 301) };
    const cases = [
      [secret, got.headers, got.body],
      [secret, got.headers, `${got.body} `],
      [`${secret}x`, got.headers, got.body],
      [secret, old, got.body],
      [secret, { ...got.headers, 'churngrid-signature': '' }, got.body],
      [secret, {}, got.body],
      [secret, { ...got.headers, 'churngrid-timestamp': '²' }, got.body],
      [secret, { ...got.headers, 'churngrid-timestamp': '9'.repeat(400) }, got.body],
    ];
    const right = cases.map((_, i) => i === 0);
    const folder = mkdtempSync(join(tmpdir(), 'churngrid-'));
    try {
      writeFileSync(join(folder, 'cases.json'), JSON.stringify(cases));
      writeFileSync(join(folder, 'genuine.mjs'), GENUINE.js);
      const { isGenuine } = await import(pathToFileURL(join(folder, 'genuine.mjs')).href);
      const written = (h: Record<string, string>) =>
        Object.fromEntries(Object.entries(h).map(([k, v]) => [k.replace('churngrid', 'ChurnGrid'), v]));
      for (const make of [(h: object) => h, written, (h: Record<string, string>) => new Headers(h)])
        expect(cases.map(([s, h, b]) => isGenuine(s, make(h as Record<string, string>), b))).toEqual(right);
      // Python's own servers look a header up whatever its case, and a plain dictionary does not
      writeFileSync(
        join(folder, 'try.py'),
        `${GENUINE.python}
import json, sys
from email.message import Message
def headers(given):
    all = Message()
    for name, value in given.items():
        all[name] = value
    return all
cases = json.load(open(sys.argv[1], encoding="utf-8"))
print(json.dumps([[is_genuine(s, make(h), b.encode()) for s, h, b in cases] for make in (headers, dict)]))
`,
      );
      const python = ['scripts/uv.mjs', 'run', '--project', 'python/contract', 'python'];
      const { stdout, stderr } = spawnSync('node', [...python, join(folder, 'try.py'), join(folder, 'cases.json')], {
        encoding: 'utf8',
        cwd: new URL('../../..', import.meta.url),
      });
      expect(JSON.parse(stdout || '[]'), stderr).toEqual([right, right]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe('an address that does not answer', () => {
  it('is tried again with growing waits for 24 hours, then paused, and it is written down', async () => {
    const { id } = await add();
    const owner = await makeMember(t, harbour.orgId, 'owner');
    const told = () => new Notifications(t).list({ ...harbour, actor: { ...harbour.actor, id: owner } }, 'owner');
    receiver.answer = () => 500;
    await happens();
    await sendDue(parts);
    const tries = async () => (await hooks.calls(harbour, id)).calls[0];
    expect(await tries()).toMatchObject({ status: 'waiting', tries: 1, answer: 500 });
    const waits = [];
    for (let left = 30; left > 0; left--) {
      const call = await tries();
      if (!call?.nextAt) break;
      const minutes = Math.ceil((call.nextAt.getTime() - Date.now()) / 60_000);
      waits.push(minutes);
      await later(minutes - 0.5);
      expect((await tries())?.tries).toBe(call.tries);
      await later(1);
    }
    // Each a little later than the last, and the last at the very end
    expect(waits.slice(0, 6)).toEqual([1, 5, 15, 60, 180, 360]);
    const spent = waits.reduce((all, w) => all + w + 0.5, 0);
    expect(spent).toBeGreaterThanOrEqual(24 * 60);
    expect(spent).toBeLessThan(24 * 60 + 10);
    expect(await tries()).toMatchObject({ status: 'failed', tries: 10, answer: 500 });
    expect((await hooks.list(harbour)).hooks).toMatchObject([{ status: 'stopped' }]);
    expect((await trail()).filter((e) => e.includes('paused'))).toEqual([
      'hook.changed: Webhook paused, because every call failed for 24 hours',
    ]);
    const before = receiver.received.length;
    await happens();
    await later(60);
    expect(receiver.received).toHaveLength(before);
    expect(await told()).toMatchObject({ unread: 1, notes: [{ kind: 'hook.paused' }] });
    await hooks.resume(harbour, id);
    expect((await told()).unread).toBe(0);
  });
  it('gets one call at a time after a few failures, and all of them once it works', async () => {
    await add();
    receiver.answer = () => undefined;
    for (let i = 0; i < 12; i++) await happens(harbour, `Source ${i}`);
    await sendDue(parts);
    const first = receiver.received.length;
    expect(first).toBeLessThanOrEqual(6);
    receiver.answer = () => 503;
    await later(6);
    expect(receiver.received).toHaveLength(first + 1);
    receiver.answer = () => 200;
    receiver.received.length = 0;
    await later(60);
    expect(new Set(sources()).size).toBe(12);
  });
  it('gets all of them, also when the one before ends just as the next is asked for', async () => {
    await add();
    for (let i = 0; i < 3; i++) await happens(harbour, `Source ${i}`);
    // In doubt, so each has to wait for the one before
    await t.asAdmin(
      (admin) => admin`update churngrid.webhooks set failures = 5, hold_until = now() - interval '1 minute'`,
    );
    const late: SendParts['db'] = {
      ...t.db,
      // What it finds is known only when the call that was under way has ended
      withoutTenant: async (work) => {
        const found = await t.db.withoutTenant(work);
        await new Promise((done) => setTimeout(done, 500));
        return found;
      },
    };
    await sendDue({ ...parts, db: late });
    expect(new Set(sources()).size).toBe(3);
  });
  it('is not paused when only one kind of call fails', async () => {
    const { id } = await add();
    receiver.answer = ({ body }) => (body.includes('Broken') ? 400 : 200);
    await happens(harbour, 'Broken');
    await sendDue(parts);
    // At the very beginning, and never again
    await happens();
    for (const minutes of [1, 5, 15, 60, 180, 360, 360, 360, 360]) await later(minutes + 1);
    const { calls } = await hooks.calls(harbour, id);
    expect(calls.map((c) => c.status).sort()).toEqual(['failed', 'sent']);
    expect((await hooks.list(harbour)).hooks).toMatchObject([{ status: 'failing' }]);
  });
  it('does not hold up anybody else', async () => {
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    await add(other, ['source.drift'], `https://${HOST}:8443/tidewell`);
    await add();
    receiver.answer = ({ path }) => (path === '/tidewell' ? 200 : undefined);
    for (let i = 0; i < 8; i++) await happens();
    await happens(other);
    const sending = sendDue(parts);
    await expect
      .poll(async () => (await hooks.list(other)).hooks[0]?.last?.status, { timeout: 900, interval: 50 })
      .toBe('sent');
    await sending;
  });
  it('is asked for nothing twice at once, by however many workers', async () => {
    await add();
    // Slow enough for every worker to come past while a call is under way
    receiver.answer = () => undefined;
    for (let i = 0; i < 4; i++) await happens(harbour, `Source ${i}`);
    await Promise.all([sendDue(parts), sendDue(parts), sendDue(parts)]);
    expect(sources().sort()).toEqual(['Source 0', 'Source 1', 'Source 2', 'Source 3']);
  });
  it('is called again when a worker was gone before it wrote down what came of it', async () => {
    const { id } = await add();
    await happens();
    await t.db.withoutTenant((tx) => tx.execute(sql`select * from churngrid.webhook_claim(90, 4)`));
    await sendDue(parts);
    expect(receiver.received).toEqual([]);
    expect((await hooks.calls(harbour, id)).calls).toMatchObject([{ status: 'waiting', nextAt: null }]);
    await t.asAdmin((admin) => admin`update churngrid.webhook_calls set lease_until = now()`);
    await sendDue(parts);
    expect(receiver.received).toHaveLength(1);
    expect((await hooks.calls(harbour, id)).calls).toMatchObject([{ status: 'sent', tries: 2 }]);
  });
  it('is treated like any other when not even a connection opens', async () => {
    guard.open(0, 443);
    const silent = `https://${HOST}/`;
    // It may not have been started yet
    const { id } = await add(harbour, ['source.drift'], silent);
    await happens();
    await sendDue(parts);
    expect((await hooks.calls(harbour, id)).calls).toMatchObject([{ tries: 1, problem: 'timed-out' }]);
    expect((await hooks.list(harbour)).hooks).toMatchObject([{ status: 'failing' }]);
    await later(24 * 60 + 1);
    expect((await hooks.calls(harbour, id)).calls).toMatchObject([{ status: 'failed', tries: 2 }]);
  });
  it.each<[string, () => Partial<SendParts>, string]>([
    ['guard is away', () => ({ outside: outsideOf('http://127.0.0.1:1', tokens.privateKey) }), 'guard-unreachable'],
    ['guard refuses us', () => ({ outside: outsideOf(guard.address, makeTokenKeys().privateKey) }), 'token-refused'],
    ['key is away', () => ({ vault: new Vault(new LocalKey(randomBytes(32))) }), 'own-fault'],
  ])('is not to blame when our own %s, but the call ends all the same', async (_, broken, problem) => {
    const { id } = await add();
    await happens();
    await sendDue({ ...parts, ...broken() });
    const [call] = (await hooks.calls(harbour, id)).calls;
    expect(call).toMatchObject({ status: 'waiting', tries: 0, problem });
    await later(24 * 60 + 1, { ...parts, ...broken() });
    expect((await hooks.calls(harbour, id)).calls).toMatchObject([{ status: 'failed' }]);
    expect((await hooks.list(harbour)).hooks).toMatchObject([{ status: 'active' }]);
    expect(receiver.received).toEqual([]);
  });
  it('is not paused because ChurnGrid itself was off for a day', async () => {
    const { id } = await add();
    await happens();
    receiver.answer = () => 503;
    await later(60 * 60);
    expect((await hooks.calls(harbour, id)).calls).toMatchObject([{ status: 'failed', tries: 1, answer: 503 }]);
    // Nor when the failures began before that
    await happens();
    await sendDue(parts);
    await later(60 * 60);
    expect((await hooks.list(harbour)).hooks).toMatchObject([{ status: 'failing' }]);
  });
  it('is not paused after a test that worked', async () => {
    const { id } = await add();
    receiver.answer = ({ body }) => (JSON.parse(body).test ? 200 : 400);
    for (let i = 0; i < 6; i++) await happens();
    await sendDue(parts);
    await hooks.test(harbour, id);
    expect((await hooks.list(harbour)).hooks).toMatchObject([{ status: 'active' }]);
    await later(24 * 60 + 1);
    expect((await hooks.list(harbour)).hooks).toMatchObject([{ status: 'failing' }]);
  });
  it('gives its turn to others, however much waits for it', async () => {
    const { id } = await add();
    await happens();
    await t.asAdmin(
      (
        admin,
      ) => admin`insert into churngrid.webhook_calls (webhook_id, event_id, org_id, workspace_id, type, body, run_at)
        select webhook_id, 'evt_' || lpad(n::text, 26, '0'), org_id, workspace_id, type, body, run_at - interval '1 hour'
          from churngrid.webhook_calls, generate_series(1, 5000) n where webhook_id = ${id}`,
    );
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    await add(other, ['source.drift'], `https://${HOST}:8443/tidewell`);
    await happens(other);
    const claim = () => t.db.withoutTenant((tx) => tx.execute(sql`select org_id from churngrid.webhook_claim(90, 4)`));
    const turns = [await claim(), await claim(), await claim(), await claim()].map((rows) => rows[0]?.org_id);
    // Two at once for one address, and the newer one of somebody else in between
    expect(turns).toEqual([harbour.orgId, other.orgId, harbour.orgId, undefined]);
  });
  it.each([
    [302, 'redirect-refused'],
    // It ends the connection without an answer. Waiting for one would have held up everybody's
    [101, 'connection-failed'],
    [undefined, 'timed-out'],
  ])('that answers %s is said to have %s', async (status, problem) => {
    const { id } = await add();
    receiver.answer = () => status;
    expect(await hooks.test(harbour, id)).toMatchObject({ answer: null, problem });
  });
});

describe('where it goes', () => {
  it.each([
    ['', 'Enter a full address that starts with https://.'],
    [`http://${HOST}/`, 'Enter a full address that starts with https://.'],
    [`https://marta:word@${HOST}/`, 'Leave the user name and password out of the address.'],
    [`https://${HOST}:5432/`, 'Use port 443 or 8443.'],
    [`https://${HOST}/${'x'.repeat(2000)}`, 'Use at most 2,000 characters.'],
    ['https://nowhere.example/', 'Nothing on the internet is called nowhere.example.'],
    ['https://127.0.0.1/', PRIVATE],
    ['https://169.254.169.254/latest', PRIVATE],
    ['https://[::1]/', PRIVATE],
  ])('cannot be “%s”', async (url, message) => {
    expect(await fault(add(harbour, ['source.drift'], url))).toBe(message);
    expect((await hooks.list(harbour)).hooks).toEqual([]);
    expect((await trail()).length).toBe(message.includes('private') ? 1 : 0);
  });
  it('is looked at again at every call, so an address that turns private later is refused', async () => {
    const { id } = await add();
    guard.names[HOST] = ['10.0.0.5'];
    await happens();
    await sendDue(parts);
    expect(receiver.received).toEqual([]);
    expect((await hooks.calls(harbour, id)).calls).toMatchObject([{ status: 'waiting', problem: 'address-refused' }]);
    guard.names[HOST] = [PUBLIC];
    await later(1);
    expect(receiver.received).toHaveLength(1);
  });
  it('may be somewhere that has not been started yet', async () => {
    expect(await fault(add(harbour, ['source.drift'], `https://${HOST}/`))).toBe('done');
  });
  it('is not written into the trail beyond its host, because the rest may be a secret', async () => {
    const { id, secret } = await add();
    await hooks.test(harbour, id);
    await hooks.pause(harbour, id);
    await hooks.resume(harbour, id);
    await hooks.remove(harbour, id);
    const kept = JSON.stringify(await t.asAdmin((admin) => admin`select * from churngrid.ledger_entries`));
    expect(kept).toContain(HOST);
    expect(kept).not.toContain('team=7');
    expect(kept).not.toContain(secret);
    expect(await trail()).toEqual(
      ['removed', 'resumed', 'paused', 'tested', 'added'].map((what) => `hook.changed: Webhook ${what}`),
    );
  });
});

describe('its address', () => {
  const kept = async () => JSON.stringify(await t.asAdmin((admin) => admin`select * from churngrid.webhooks`));
  it('is kept sealed, and shown to whoever may look after webhooks', async () => {
    await add();
    expect(await kept()).not.toContain('harbour.example');
    expect((await hooks.list(harbour)).hooks).toMatchObject([{ url: URL_ }]);
  });
  it('is sealed later in one from before that was done, which works all the while', async () => {
    const { id } = await add();
    await t.asAdmin((admin) => admin`update churngrid.webhooks set url = ${URL_}, address = null`);
    const works = async (source: string) => {
      await happens(harbour, source);
      await sendDue(parts);
      expect(sources()).toContain(source);
      expect((await hooks.list(harbour)).hooks).toMatchObject([{ id, url: URL_ }]);
      expect(await fault(add())).toMatch(/already/);
    };
    await works('before');
    await sealAddresses(parts);
    await sealAddresses(parts);
    expect(await kept()).not.toContain('harbour.example');
    await works('after');
    expect((await trail()).filter((e) => e.includes('encrypted'))).toEqual(['hook.changed: Webhook address encrypted']);
  });
  it('is sealed although the key of an organisation before it does not open', async () => {
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    await add(other);
    await add();
    await t.asAdmin((admin) => admin`update churngrid.webhooks set url = ${URL_}, address = null`);
    await t.db.withTenant(other, (tx) => parts.vault.destroy(tx, other));
    await expect(sealAddresses(parts)).rejects.toThrow();
    const open = await t.asAdmin((admin) => admin`select org_id from churngrid.webhooks where url is not null`);
    expect(open).toEqual([{ org_id: other.orgId }]);
  });
  it('does not have to be readable for somebody to remove it', async () => {
    const { id } = await add();
    await new Webhooks({ ...parts, vault: new Vault(new LocalKey(randomBytes(32))) }).remove(harbour, id);
    expect((await hooks.list(harbour)).hooks).toEqual([]);
    expect(await trail()).toContain('hook.changed: Webhook removed');
  });
});

describe('looking after them', () => {
  it('needs something to send, an address of its own and room', async () => {
    const both = await add(harbour, [], 'http://x').catch((e: Fault) => e.errors.map((x) => x.field));
    expect(both).toEqual(['url', 'events']);
    // Two at once, as when somebody presses twice
    const twice = await Promise.all([fault(add()), fault(add())]);
    expect(twice.sort()).toEqual([expect.stringMatching(/already/), 'done']);
    expect(await fault(add(harbour, ['model.live'], `${URL_}#top`))).toMatch(/^This address has a webhook already\./);
    for (let i = 1; i < 20; i++) await add(harbour, ['model.live'], `https://${HOST}:8443/${i}`);
    expect(await fault(add(harbour, ['model.live'], `https://${HOST}:8443/20`))).toBe('not-allowed');
  });
  it('a test shows all of what was sent, and is not tried again', async () => {
    const { id } = await add(harbour, ['run.finished', 'source.drift']);
    receiver.answer = () => 404;
    const said = await hooks.test(harbour, id);
    const [got] = receiver.received;
    expect(said).toMatchObject({ url: URL_, answer: 404, problem: null, body: got?.body });
    expect(got?.headers['churngrid-signature']).toBe(said.headers['ChurnGrid-Signature']);
    expect(JSON.parse(said.body)).toMatchObject({
      type: 'run.finished',
      test: true,
      ...WEBHOOK_EVENTS['run.finished'].example,
    });
    await later(60);
    expect(receiver.received).toHaveLength(1);
    expect((await hooks.list(harbour)).hooks).toMatchObject([
      { status: 'active', last: { test: true, status: 'failed', answer: 404 } },
    ]);
  });
  it('a paused one is sent nothing, and nothing later either, but can be tested', async () => {
    const { id } = await add();
    await happens(harbour, 'before');
    await hooks.pause(harbour, id);
    await hooks.pause(harbour, id);
    await happens(harbour, 'while');
    await sendDue(parts);
    expect(receiver.received).toEqual([]);
    expect((await hooks.test(harbour, id)).answer).toBe(200);
    receiver.received.length = 0;
    await hooks.resume(harbour, id);
    await happens(harbour, 'after');
    await sendDue(parts);
    expect(sources()).toEqual(['after']);
  });
  it('says what came of a call that was under way when it was paused', async () => {
    const { id } = await add();
    await happens();
    receiver.answer = () => undefined;
    const sending = sendDue(parts);
    await expect.poll(() => receiver.received.length).toBe(1);
    await hooks.pause(harbour, id);
    await sending;
    expect((await hooks.calls(harbour, id)).calls).toMatchObject([{ status: 'failed', problem: 'timed-out' }]);
    expect((await hooks.list(harbour)).hooks).toMatchObject([{ status: 'paused' }]);
  });
  it('does not say that something is on its way that happened just as it was paused', async () => {
    const { id } = await add();
    await t.db.withTenant(harbour, async (tx) => {
      await emit(tx, harbour, { type: 'source.drift', goal: null, data: { source_id: 'src_1', source: 'x' } });
      await hooks.pause(harbour, id);
    });
    expect((await hooks.calls(harbour, id)).calls).toMatchObject([{ status: 'failed', tries: 0, nextAt: null }]);
  });
  it('does not hold up anybody else while somebody changes it', async () => {
    await add();
    await happens();
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    await add(other, ['source.drift'], `https://${HOST}:8443/tidewell`);
    await happens(other);
    await t.asAdmin((admin) =>
      admin.begin(async (tx) => {
        await tx`select * from churngrid.webhook_calls where org_id = ${harbour.orgId} for update`;
        await sendDue(parts);
      }),
    );
    expect(receiver.received.map((r) => r.path)).toEqual(['/tidewell']);
  });
  it('removing one takes its secret, its address and what waited with it', async () => {
    const { id } = await add();
    await happens();
    await hooks.remove(harbour, id);
    await sendDue(parts);
    expect(receiver.received).toEqual([]);
    const left = await t.asAdmin(
      (admin) => admin`select id from churngrid.sealed_values where org_id = ${harbour.orgId}`,
    );
    expect(left).toHaveLength(0);
  });
  it('never waits for what somebody does with a webhook, which could end in a deadlock', async () => {
    const { id } = await add();
    await t.db
      .withTenant(harbour, async (tx) => {
        await append(tx, harbour, { type: 'source.failed', text: 'Something else first' });
        // It holds the webhook, and waits for the trail
        const removing = hooks.remove(harbour, id);
        await new Promise((done) => setTimeout(done, 300));
        await emit(tx, harbour, { type: 'source.drift', goal: null, data: { source_id: 'src_1', source: 'x' } });
        return { removing };
      })
      .then(({ removing }) => removing);
    expect((await hooks.list(harbour)).hooks).toEqual([]);
  });
  it('belongs to one workspace', async () => {
    const { id } = await add();
    await happens();
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    const next = { ...harbour, workspaceId: newId('workspace') };
    await t.db.withTenant(next, (tx) =>
      tx.insert(schema.workspaces).values({ id: next.workspaceId, orgId: next.orgId, name: 'Hardware repairs' }),
    );
    for (const them of [other, next]) {
      expect((await hooks.list(them)).hooks).toEqual([]);
      for (const what of ['calls', 'test', 'pause', 'resume', 'remove'] as const)
        expect(await fault(hooks[what](them, id)), what).toBe('not-found');
    }
    expect(receiver.received).toEqual([]);
    expect((await hooks.list(harbour)).hooks).toHaveLength(1);
  });
  it('shows calls for seven days', async () => {
    const { id } = await add();
    await happens(harbour, 'old');
    await sendDue(parts);
    await later(7 * 24 * 60 + 1);
    expect((await hooks.calls(harbour, id)).calls).toEqual([]);
    await happens();
    await tidy(t.db);
    const left = await t.asAdmin((admin) => admin`select status from churngrid.webhook_calls`);
    expect(left.map((r) => r.status)).toEqual(['waiting']);
  });
  it('go with their workspace', async () => {
    await add();
    await happens();
    await t.asAdmin((admin) => admin`delete from churngrid.workspaces where id = ${harbour.workspaceId}`);
    const left = await t.asAdmin((admin) => admin`select id from churngrid.webhooks`);
    expect(left).toHaveLength(0);
  });
});
