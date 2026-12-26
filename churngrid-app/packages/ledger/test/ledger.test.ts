import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUDIT_GROUPS, AUDIT_TYPES, auditGroup, type NewAuditEntry } from '@churngrid/contract';
import type { Tenant } from '@churngrid/db';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actors, anchorAll, append, check, compareWithAnchors, FileAnchors, read } from '../src/index.ts';

let t: TestDatabase;
let admin: postgres.Sql;
let tenant: Required<Tenant>;
beforeAll(async () => {
  t = await startDatabase();
  admin = postgres(t.urls.admin, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await admin?.end();
  await t?.stop();
});
beforeEach(async () => {
  tenant = await makeTenant(t.db);
});

const entry = (i: number): NewAuditEntry => ({
  type: 'bands.saved',
  text: `High risk now starts at ${i}%`,
  detail: { from: 40, to: i },
});
const write = (n: number, on: Tenant = tenant) =>
  t.db.withTenant(on, async (tx) => {
    for (let i = 1; i <= n; i++) await append(tx, on, entry(i));
  });
const checked = (on: Tenant = tenant) => t.db.withTenant(on, check);
const code = (work: Promise<unknown>) =>
  work.then(
    () => 'allowed',
    (e) => e.cause?.code ?? e.code ?? String(e),
  );

describe('the chain', () => {
  it('holds when nothing was touched, including the oldest entry', async () => {
    expect(await checked()).toMatchObject({ ok: true, entries: 0, head: null });
    await write(5);
    expect(await checked()).toMatchObject({ ok: true, entries: 5, brokenAt: null });
    const [newest] = await t.db.withTenant(tenant, (tx) => read(tx, {}, 1));
    expect(newest).toMatchObject({ seq: 5, type: 'bands.saved', detail: { from: 40, to: 5 } });
  });

  it.each([
    ['its words changed', "set text = 'Nothing happened'", 'It was changed'],
    ['its time changed', "set at = at - interval '1 day'", 'It was changed'],
    ['another person blamed', `set actor = '{"id":"usr_other"}'`, 'It was changed'],
    ['its detail changed', `set detail = '{"from":1}'`, 'Its detail was changed'],
    ['its detail quietly emptied', 'set detail = null', 'Its detail was changed'],
    [
      'a fingerprint recalculated to match',
      "set text = 'x', hash = churngrid.ledger_hash(row(org_id,chain,seq,at,type,actor,goal,'x',ref,detail,detail_hash,detail_removed,prev,hash)::churngrid.ledger_entries)",
      null,
    ],
  ])('names entry 3 when it has %s', async (_, change, reason) => {
    await write(6);
    await admin.unsafe(`update churngrid.ledger_entries ${change} where chain = '${tenant.workspaceId}' and seq = 3`);
    const result = await checked();
    // Making entry 3 fit itself means entry 4 no longer follows it
    expect(result).toMatchObject(
      reason
        ? { ok: false, brokenAt: 3, reason }
        : { ok: false, brokenAt: 4, reason: 'It does not follow the entry before' },
    );
  });

  it('notices a missing entry', async () => {
    await write(4);
    await admin`delete from churngrid.ledger_entries where chain = ${tenant.workspaceId} and seq = 2`;
    expect(await checked()).toMatchObject({ ok: false, brokenAt: 3, reason: 'An entry is missing' });
  });

  it('stays whole when two hundred things happen at once', async () => {
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    await Promise.all(Array.from({ length: 200 }, (_, i) => write(1, i % 4 === 0 ? other : tenant)));
    expect(await checked()).toMatchObject({ ok: true, entries: 150 });
    expect(await checked(other)).toMatchObject({ ok: true, entries: 50 });
  });

  it('is undone together with the change it describes', async () => {
    await expect(
      t.db.withTenant(tenant, async (tx) => {
        await append(tx, tenant, entry(1));
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');
    expect(await checked()).toMatchObject({ ok: true, entries: 0 });
  });
});

describe('reading', () => {
  const seqs = (wanted: Parameters<typeof read>[1], limit?: number) =>
    t.db.withTenant(tenant, async (tx) => (await read(tx, wanted, limit)).map((e) => e.seq));
  it('gives the newest first, a page at a time, by kind, person, age and words', async () => {
    const other: Tenant = { ...tenant, actor: { ...tenant.actor, id: 'usr_other' } };
    await t.db.withTenant(tenant, async (tx) => {
      await append(tx, tenant, { type: 'member.invited', text: 'Invited someone', ref: 'inv_1' });
      await append(tx, other, { type: 'access.denied', text: 'Refused: 100% of it' });
      await append(tx, tenant, { type: 'scores.run', text: 'Scored a_b' });
    });
    expect(await seqs({}, 2)).toEqual([3, 2]);
    expect(await seqs({ before: 2 })).toEqual([1]);
    expect(await seqs({ upTo: 2 })).toEqual([2, 1]);
    expect(await seqs({ group: 'Refused' })).toEqual([2]);
    expect(await seqs({ actor: 'usr_other' })).toEqual([2]);
    expect(await seqs({ search: 'INVITED' })).toEqual([1]);
    expect(await seqs({ search: 'inv_1' })).toEqual([1]);
    // Neither of these means "anything"
    expect(await seqs({ search: '%' })).toEqual([2]);
    expect(await seqs({ search: 'a_b' })).toEqual([3]);
    expect(await seqs({ search: 'axb' })).toEqual([]);
    await admin`update churngrid.ledger_entries set at = at - interval '8 days' where chain = ${tenant.workspaceId} and seq = 1`;
    expect(await seqs({ days: 7 })).toEqual([3, 2]);
    expect(await t.db.withTenant(tenant, actors)).toHaveLength(2);
  });
  it('puts every kind of entry in one group', () => {
    const halves = Object.values(AUDIT_GROUPS).flat();
    expect(new Set(halves).size).toBe(halves.length);
    expect(AUDIT_TYPES.filter((type) => !auditGroup(type))).toEqual([]);
    expect(halves.filter((h) => !AUDIT_TYPES.some((type) => type.startsWith(`${h}.`)))).toEqual([]);
  });
});

describe('who may do what', () => {
  it('keeps the organisation’s trail and each workspace’s apart', async () => {
    const org: Tenant = { orgId: tenant.orgId, actor: tenant.actor };
    await write(2);
    await write(3, org);
    expect((await checked()).entries).toBe(2);
    expect((await checked(org)).entries).toBe(3);
  });
  it('refuses a workspace that belongs to someone else', async () => {
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    await expect(write(1, { ...tenant, workspaceId: other.workspaceId })).rejects.toThrow();
    expect((await checked(other)).entries).toBe(0);
  });
  it('gives the application no way to change or remove an entry', async () => {
    await write(1);
    const app = postgres(t.urls.app, { max: 1 });
    try {
      for (const statement of [
        "update churngrid.ledger_entries set text = 'x'",
        'delete from churngrid.ledger_entries',
        'truncate churngrid.ledger_entries',
        "insert into churngrid.ledger_entries (chain, seq) values ('x', 1)",
        'select churngrid.ledger_remove_detail(1)',
      ])
        expect(await code(app.unsafe(statement)), statement).toBe('42501');
      expect(await code(app.unsafe("select churngrid.ledger_append('bands.saved', '{}', null, 'x', null, null)"))).toBe(
        'P0001',
      );
    } finally {
      await app.end();
    }
  });
  it('lets the privacy role remove detail without breaking the chain', async () => {
    await write(4);
    const privacy = postgres(t.urls.privacy, { max: 1 });
    try {
      await privacy.begin(async (tx) => {
        await tx`select set_config('app.org_id', ${tenant.orgId}, true), set_config('app.workspace_id', ${tenant.workspaceId}, true)`;
        expect((await tx`select churngrid.ledger_remove_detail(2) as done`)[0]?.done).toBe(true);
      });
      expect(await code(privacy.unsafe("update churngrid.ledger_entries set text = 'x'"))).toBe('42501');
    } finally {
      await privacy.end();
    }
    expect(await checked()).toMatchObject({ ok: true, entries: 4, removed: 1 });
  });
  it('refuses a kind of entry nobody has defined', async () => {
    await expect(
      t.db.withTenant(tenant, (tx) => append(tx, tenant, { type: 'made.up' as never, text: 'x' })),
    ).rejects.toThrow();
  });
});

describe('anchors', () => {
  it('catch a chain that was rewritten from the start', async () => {
    const store = new FileAnchors(mkdtempSync(join(tmpdir(), 'churngrid-anchors-')));
    await write(3);
    expect((await anchorAll(t.db, store)).chains).toBeGreaterThan(0);
    await write(1);
    expect(await compareWithAnchors(t.db, tenant, store)).toBeNull();
    // Someone with full control of the database replaces every entry with new ones that fit together
    await admin`delete from churngrid.ledger_entries where chain = ${tenant.workspaceId}`;
    await write(4);
    expect((await checked()).ok).toBe(true);
    expect(await compareWithAnchors(t.db, tenant, store)).toMatchObject({ chain: tenant.workspaceId, seq: 3 });
  });
  it('are compared by the worker with the copy before, so a rewritten chain is noticed within the hour', async () => {
    const store = new FileAnchors(mkdtempSync(join(tmpdir(), 'churngrid-anchors-')));
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    const at = (hours: number) => new Date(Date.UTC(2026, 11, 26, hours));
    await write(3);
    await write(2, other);
    await anchorAll(t.db, store, at(1));
    await write(1);
    expect((await anchorAll(t.db, store, at(2))).changed).toEqual([]);
    await admin`delete from churngrid.ledger_entries where chain = ${tenant.workspaceId}`;
    await write(4);
    await admin`delete from churngrid.ledger_entries where chain = ${other.workspaceId}`;
    // The worker was stopped for a week, and still finds it
    const { changed } = await anchorAll(t.db, store, at(2 + 7 * 24));
    expect(changed.toSorted((a, b) => b.seq - a.seq)).toEqual([
      { chain: tenant.workspaceId, seq: 4, gone: false },
      { chain: other.workspaceId, seq: 2, gone: true },
    ]);
    expect(await compareWithAnchors(t.db, tenant, new FileAnchors('nowhere'))).toBe('none');
  });
  it('are never overwritten', async () => {
    const store = new FileAnchors(mkdtempSync(join(tmpdir(), 'churngrid-anchors-')));
    const at = new Date('2026-12-26T06:00:00Z');
    await store.write(at, []);
    await expect(store.write(at, [])).rejects.toThrow(/EEXIST/);
  });
});
