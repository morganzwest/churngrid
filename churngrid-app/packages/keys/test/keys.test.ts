import { type Fault, newId } from '@churngrid/contract';
import { schema, sql, type Tenant } from '@churngrid/db';
import { append, read } from '@churngrid/ledger';
import { enqueue } from '@churngrid/queue';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type KeyForm, Keys } from '../src/index.ts';

let t: TestDatabase;
let keys: Keys;
let harbour: Required<Tenant>;
beforeAll(async () => {
  t = await startDatabase();
  keys = new Keys(t.db);
});
afterAll(() => t?.stop());
beforeEach(async () => {
  harbour = await makeTenant(t.db);
});
const FROM = '203.0.113.7';
const form = (more: Partial<KeyForm> = {}): KeyForm => ({
  name: 'CRM nightly job',
  can: ['scores:write', 'scores:read'],
  days: 90,
  addresses: [],
  ...more,
});
const fault = (work: Promise<unknown>) =>
  work.then(
    () => 'let in',
    (e: Fault) => e.errors[0]?.field ?? e.kind,
  );
const trail = async () => (await t.db.withTenant(harbour, (tx) => read(tx))).map((e) => `${e.type}: ${e.text}`);
const set = (id: string, change: string) =>
  t.asAdmin((admin) => admin.unsafe(`update churngrid.api_keys set ${change} where id = '${id}'`));

describe('a key', () => {
  it('is shown once, and only its fingerprint and first characters are kept', async () => {
    const made = await keys.make(harbour, form());
    expect(made.key).toMatch(/^cg_[\w-]{43}$/);
    const { keys: list } = await keys.list(harbour);
    expect(list).toMatchObject([{ start: made.key.slice(0, 12), status: 'active', usedAt: null, days: 90 }]);
    // Everything the database holds, the trail and its details included
    const everything = await t.asAdmin(async (admin) =>
      JSON.stringify([
        await admin`select * from churngrid.api_keys`,
        await admin`select * from churngrid.ledger_entries`,
      ]),
    );
    expect(everything).toContain(made.key.slice(0, 12));
    expect(everything).not.toContain(made.key.slice(0, 13));
    // The trail outlives the key, so it does not hold the name
    expect(await trail()).toEqual(['key.created: API key created']);
  });
  it('says whose it is and what it may do, and when it was last used', async () => {
    const { id, key } = await keys.make(harbour, form());
    const entered = await keys.enter(key, FROM);
    expect(entered).toMatchObject({ id, name: 'CRM nightly job', workspace: 'Harbour IT Support main' });
    expect(entered.tenant).toEqual({
      orgId: harbour.orgId,
      workspaceId: harbour.workspaceId,
      actor: { kind: 'key', id, route: 'API', address: FROM },
    });
    const used = async () => (await keys.list(harbour)).keys[0]?.usedAt;
    const first = await used();
    expect(first?.getTime()).toBeGreaterThan(Date.now() - 60_000);
    await keys.enter(key, FROM);
    expect(await used()).toEqual(first);
  });
  it.each(['', 'cg_', 'x', `cg_${'A'.repeat(43)}`, `cg_${'A'.repeat(44)}`, `cg_${"'".repeat(43)}`])(
    'that nobody made is refused: “%s”',
    async (key) => expect(await fault(keys.enter(key, FROM))).toBe('bad-key'),
  );
  it('needs a name of its own, something to do, and addresses that are addresses', async () => {
    for (const [more, field] of [
      [{ name: ' ' }, 'name'],
      [{ name: 'x'.repeat(81) }, 'name'],
      [{ can: [] }, 'can'],
      [{ addresses: ['harbour.example'] }, 'addresses'],
      [{ addresses: Array.from({ length: 51 }, (_, i) => `203.0.113.${i}`) }, 'addresses'],
    ] as const)
      expect(await fault(keys.make(harbour, form(more as Partial<KeyForm>))), field).toBe(field);
    await keys.make(harbour, form());
    expect(await fault(keys.make(harbour, form({ name: 'crm NIGHTLY job ' })))).toBe('name');
    const together = await Promise.all(['one', 'one', 'one'].map((name) => fault(keys.make(harbour, form({ name })))));
    expect(together.sort()).toEqual(['let in', 'name', 'name']);
    // In another workspace it is another key
    expect(await fault(keys.make(await makeTenant(t.db, 'Tidewell Payroll'), form()))).toBe('let in');
  });
  it('may do only what it was given', async () => {
    const entered = await keys.enter((await keys.make(harbour, form({ can: ['scores:read'] }))).key, FROM);
    expect(await fault(keys.needs(entered, 'scores:read'))).toBe('let in');
    for (const not of ['scores:write', 'records:write', 'models:read'] as const)
      expect(await fault(keys.needs(entered, not)), not).toBe('not-allowed');
    expect((await trail()).filter((e) => e.startsWith('access'))).toEqual([
      'access.denied: Refused an API key: it does not have the permission',
    ]);
  });
  it('works only from its addresses, if it has any', async () => {
    const { key } = await keys.make(harbour, form({ addresses: ['203.0.113.0/24', ' 2001:db8::1 ', ''] }));
    for (const from of [FROM, '2001:db8::1']) expect(await fault(keys.enter(key, from))).toBe('let in');
    for (const from of ['198.51.100.1', null]) expect(await fault(keys.enter(key, from))).toBe('not-allowed');
  });
  it('opens nothing while its workspace or its organisation is being deleted', async () => {
    const { key } = await keys.make(harbour, form());
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    const theirs = await keys.make(other, form());
    const { orgId, workspaceId } = harbour;
    for (const workspace of [workspaceId, null]) {
      await t.db.withTenant(harbour, (tx) =>
        tx.execute(sql`insert into churngrid.deletions (org_id, workspace_id, person)
          values (${orgId}, ${workspace}, 'usr_test')`),
      );
      expect(await fault(keys.enter(key, FROM))).toBe('not-allowed');
      expect(await fault(keys.enter(theirs.key, FROM))).toBe('let in');
      await t.db.withTenant(harbour, (tx) => tx.delete(schema.deletions));
      expect(await fault(keys.enter(key, FROM))).toBe('let in');
    }
  });
  it('stops when its time is over', async () => {
    const { id, key } = await keys.make(harbour, form({ days: 30 }));
    const [row] = (await keys.list(harbour)).keys;
    const days = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    await set(id, "expires_at = now() - interval '1 second'");
    expect(await fault(keys.enter(key, FROM))).toBe('bad-key');
    expect((await keys.list(harbour)).keys[0]?.status).toBe('expired');
    // Its name is free again
    expect(await fault(keys.make(harbour, form()))).toBe('let in');
    await set(id, "expires_at = now() - interval '31 days'");
    expect((await keys.list(harbour)).keys).toHaveLength(1);
  });
  it('that is refused again and again is written down once an hour for each reason', async () => {
    const { id, key } = await keys.make(harbour, form({ addresses: [FROM] }));
    await Promise.all(Array.from({ length: 8 }, () => fault(keys.enter(key, '198.51.100.1'))));
    await keys.revoke(harbour, id);
    for (let i = 0; i < 3; i++) await fault(keys.enter(key, FROM));
    const refusals = async () => (await trail()).filter((e) => e.startsWith('access.denied')).length;
    expect(await refusals()).toBe(2);
    await set(id, `refused = jsonb_build_object('revoked', now() - interval '61 minutes')`);
    await fault(keys.enter(key, FROM));
    expect(await refusals()).toBe(3);
  });
});

it('does not hold up other work in the workspace', async () => {
  // As when a source is settled: an entry in the trail, and then a job that belongs to the workspace
  await t.db
    .withTenant(harbour, async (tx) => {
      await append(tx, harbour, { type: 'source.changed', text: 'Settled' });
      const making = keys.make(harbour, form());
      await new Promise((done) => setTimeout(done, 300));
      await enqueue(tx, harbour, { kind: 'copy' });
      return { making };
    })
    .then(({ making }) => making);
  expect((await keys.list(harbour)).keys).toHaveLength(1);
});

describe('replacing a key', () => {
  it('leaves the old one working for 24 hours and no longer', async () => {
    const old = await keys.make(harbour, form({ addresses: [FROM] }));
    const fresh = await keys.replace(harbour, old.id);
    expect(fresh.key).not.toBe(old.key);
    for (const { key } of [old, fresh]) expect(await fault(keys.enter(key, FROM))).toBe('let in');
    const { keys: list } = await keys.list(harbour);
    expect(list).toMatchObject([
      { id: fresh.id, status: 'active', name: 'CRM nightly job', can: ['scores:write', 'scores:read'], days: 90 },
      { id: old.id, status: 'replaced' },
    ]);
    const hours = ((list[1]?.expiresAt.getTime() ?? 0) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    await set(old.id, "expires_at = expires_at - interval '24 hours 1 second'");
    expect(await fault(keys.enter(old.key, FROM))).toBe('bad-key');
    expect(await fault(keys.enter(fresh.key, FROM))).toBe('let in');
  });
  it('does not make an old one last longer', async () => {
    const { id } = await keys.make(harbour, form());
    await set(id, "expires_at = now() + interval '1 hour'");
    await keys.replace(harbour, id);
    const [, old] = (await keys.list(harbour)).keys;
    expect(old?.expiresAt.getTime()).toBeLessThan(Date.now() + 3_601_000);
  });
  it('happens once, however often it is pressed', async () => {
    const { id } = await keys.make(harbour, form());
    const answers = await Promise.all([1, 2, 3].map(() => fault(keys.replace(harbour, id))));
    expect(answers.sort()).toEqual(['let in', 'not-allowed', 'not-allowed']);
    expect((await keys.list(harbour)).keys).toHaveLength(2);
  });
});

describe('revoking a key', () => {
  it('stops it at the next request, one that is being replaced as well', async () => {
    const old = await keys.make(harbour, form());
    const fresh = await keys.replace(harbour, old.id);
    await keys.revoke(harbour, old.id);
    await keys.revoke(harbour, old.id);
    expect(await fault(keys.enter(old.key, FROM))).toBe('bad-key');
    expect(await fault(keys.enter(fresh.key, FROM))).toBe('let in');
    expect((await trail()).filter((e) => e.startsWith('key.revoked'))).toHaveLength(1);
    expect(await fault(keys.replace(harbour, old.id))).toBe('not-allowed');
  });
  it('is only for keys of the same workspace', async () => {
    const { id, key } = await keys.make(harbour, form());
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    const next = { ...harbour, workspaceId: newId('workspace') };
    await t.db.withTenant(next, (tx) =>
      tx.insert(schema.workspaces).values({ id: next.workspaceId, orgId: next.orgId, name: 'Hardware repairs' }),
    );
    for (const them of [other, next, { ...other, orgId: harbour.orgId }]) {
      expect((await keys.list(them)).keys).toEqual([]);
      expect(await fault(keys.revoke(them, id))).toBe('not-found');
      expect(await fault(keys.replace(them, id))).toBe('not-found');
    }
    expect(await fault(keys.revoke(harbour, newId('apiKey')))).toBe('not-found');
    expect(await fault(keys.enter(key, FROM))).toBe('let in');
  });
});
