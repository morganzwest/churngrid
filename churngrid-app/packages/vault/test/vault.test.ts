import { randomBytes } from 'node:crypto';
import { schema, sql, type Tenant } from '@churngrid/db';
import { check } from '@churngrid/ledger';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalKey, type Purpose, Vault } from '../src/index.ts';

let t: TestDatabase;
let harbour: Required<Tenant>;
let tidewell: Required<Tenant>;
const first = new LocalKey(randomBytes(32));
const vault = new Vault(first);
const secret = 'made-up password for a reader';
beforeAll(async () => {
  t = await startDatabase();
  harbour = await makeTenant(t.db, 'Harbour IT Support');
  tidewell = await makeTenant(t.db, 'Tidewell Payroll');
});
afterAll(() => t?.stop());
const seal = (tenant: Tenant, text = secret, purpose: Purpose = 'source.credential', using = vault) =>
  t.db.withTenant(tenant, (tx) => using.seal(tx, tenant, purpose, text));
const open = (tenant: Tenant, id: string, purpose: Purpose = 'source.credential', using = vault) =>
  t.db.withTenant(tenant, (tx) => using.open(tx, tenant, purpose, id));
const organisation = (tenant: Required<Tenant>): Tenant => ({ orgId: tenant.orgId, actor: tenant.actor });

describe('a sealed value', () => {
  it('opens for the tenant and purpose it was sealed for', async () => {
    expect(await open(harbour, await seal(harbour))).toBe(secret);
    expect(await open(harbour, await seal(harbour, ''))).toBe('');
    expect(await open(harbour, await seal(harbour, 'Zoë 🔑 £'))).toBe('Zoë 🔑 £');
  });
  it('does not open for another organisation, workspace level or purpose', async () => {
    const id = await seal(harbour);
    await expect(open(tidewell, id)).rejects.toThrow('cannot be opened');
    await expect(open(organisation(harbour), id)).rejects.toThrow('cannot be opened');
    await expect(open(harbour, id, 'webhook.secret')).rejects.toThrow('cannot be opened');
  });
  it('does not open even if somebody moves the row by hand', async () => {
    const id = await seal(harbour);
    await seal(tidewell);
    // An administrator can move a row, but the tenant, purpose and ID are part of what was encrypted
    await t.asAdmin(
      (admin) =>
        admin`update churngrid.sealed_values set org_id = ${tidewell.orgId}, workspace_id = ${tidewell.workspaceId} where id = ${id}`,
    );
    await expect(open(tidewell, id)).rejects.toThrow('cannot be opened');
    const other = await seal(harbour);
    await t.asAdmin(
      (admin) => admin`update churngrid.sealed_values set purpose = 'webhook.secret' where id = ${other}`,
    );
    await expect(open(harbour, other, 'webhook.secret')).rejects.toThrow('cannot be opened');
  });
  it('does not open once a byte has changed', async () => {
    for (const column of ['nonce', 'tag', 'ciphertext']) {
      const id = await seal(harbour);
      await t.asAdmin((admin) =>
        admin.unsafe(
          `update churngrid.sealed_values set ${column} = set_byte(${column}, 0, get_byte(${column}, 0) # 1) where id = $1`,
          [id],
        ),
      );
      await expect(open(harbour, id), column).rejects.toThrow('cannot be opened');
    }
  });
  it('leaves nothing readable in the database, and never repeats', async () => {
    await seal(harbour);
    await seal(harbour);
    const rows = await t.db.withTenant(harbour, (tx) => tx.select().from(schema.sealedValues));
    const all = rows.map((r) => Buffer.from(r.ciphertext));
    expect(all.some((c) => c.includes('made-up'))).toBe(false);
    expect(new Set(all.map(String)).size).toBe(all.length);
  });
  it('cannot be changed in place', async () => {
    await seal(harbour);
    const change = t.db.withTenant(harbour, (tx) => tx.update(schema.sealedValues).set({ purpose: 'webhook.secret' }));
    await expect(change).rejects.toThrow();
  });
});

describe('an organisation’s key', () => {
  it('is made once when many ask at the same time', async () => {
    const tenant = await makeTenant(t.db, 'Fernhill Gyms');
    const ids = await Promise.all(Array.from({ length: 20 }, (_, i) => seal(tenant, `value ${i}`)));
    expect(await Promise.all(ids.map((id) => open(tenant, id)))).toEqual(ids.map((_, i) => `value ${i}`));
    expect(await t.db.withTenant(tenant, (tx) => tx.select().from(schema.orgKeys))).toHaveLength(1);
  });
  it('is not used if the transaction that made it was undone', async () => {
    const tenant = await makeTenant(t.db, 'Calder Cleaning');
    await expect(
      t.db.withTenant(tenant, async (tx) => {
        await vault.seal(tx, tenant, 'source.credential', secret);
        throw new Error('undo');
      }),
    ).rejects.toThrow('undo');
    const id = await seal(tenant);
    // Another process has nothing remembered, so it reads what was really saved
    expect(await open(tenant, id, 'source.credential', new Vault(first))).toBe(secret);
  });
  it('can be renewed, and older values still open', async () => {
    const tenant = await makeTenant(t.db, 'Brightmoor Dental');
    const before = await seal(tenant, 'before');
    expect(await t.db.withTenant(tenant, (tx) => vault.renew(tx, tenant))).toBe(2);
    const after = await seal(tenant, 'after');
    expect([await open(tenant, before), await open(tenant, after)]).toEqual(['before', 'after']);
  });
  it('can be wrapped by a new installation key without touching contents', async () => {
    const id = await seal(harbour);
    const contents = () => t.asAdmin((admin) => admin`select id, ciphertext from churngrid.sealed_values order by id`);
    const before = await contents();
    const second = new LocalKey(randomBytes(32));
    expect(await new Vault(second, [first]).wrapAgain(t.db)).toBeGreaterThan(2);
    expect(await contents()).toEqual(before);
    expect(await open(harbour, id, 'source.credential', new Vault(second))).toBe(secret);
    await expect(open(harbour, id, 'source.credential', new Vault(first))).rejects.toThrow('cannot be opened');
    expect(await new Vault(second, [first]).wrapAgain(t.db)).toBe(0);
    expect(await t.db.withTenant(organisation(harbour), check)).toMatchObject({ ok: true });
    await new Vault(first, [second]).wrapAgain(t.db);
  });
  it('once destroyed opens nothing, straight away, and is not replaced', async () => {
    const tenant = await makeTenant(t.db, 'Larkspur Studios');
    const id = await seal(tenant);
    expect(await open(tenant, id)).toBe(secret);
    await t.db.withTenant(tenant, (tx) => vault.destroy(tx, tenant));
    await expect(open(tenant, id)).rejects.toThrow('cannot be opened');
    await expect(seal(tenant)).rejects.toThrow('cannot be opened');
  });
  it('gives each file its own key', async () => {
    const salt = randomBytes(32);
    await seal(harbour);
    await seal(tidewell);
    const key = (tenant: Tenant, path: string, s = salt) =>
      t.db.withTenant(tenant, async (tx) =>
        Buffer.from(await vault.fileKey(tx, tenant.orgId, 1, path, s)).toString('hex'),
      );
    const keys = await Promise.all([
      key(harbour, 'a'),
      key(harbour, 'b'),
      key(tidewell, 'a'),
      key(harbour, 'a', randomBytes(32)),
    ]);
    expect(new Set(keys).size).toBe(4);
    expect(await key(harbour, 'a')).toBe(keys[0]);
  });
  it('list across organisations gives IDs only', async () => {
    const rows = await t.db.withoutTenant((tx) =>
      tx.execute(sql`select * from churngrid.org_keys_not_under('nothing')`),
    );
    expect(Object.keys(rows[0] ?? {})).toEqual(['org_id', 'version']);
  });
});
