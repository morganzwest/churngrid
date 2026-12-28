import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId } from '@churngrid/contract';
import { connect, schema, sql } from '@churngrid/db';
import { anchorAll, append, beginning, FileAnchors, read } from '@churngrid/ledger';
import { ageTrail } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Place } from '../src/index.ts';
import { start } from './start.ts';

let on: Awaited<ReturnType<typeof start>>;
const anchors = new FileAnchors(mkdtempSync(join(tmpdir(), 'churngrid-anchors-')));
beforeAll(async () => {
  on = await start({ anchors });
});
afterAll(() => on?.t.stop());
beforeEach(() => on.pass(61));

const owner = async () => {
  const who = await on.ready();
  const place = (await on.auth.organisations.enter(who.session, who.orgId, on.from())) as Place;
  return { ...who, place };
};
const lines = async (place: Place, filter = {}) => {
  const text = await new Response(await on.auth.trail.copy(place, filter)).text();
  return text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
};

describe('the audit trail', () => {
  it('says in plain words who did what, with names that are looked up and not stored', async () => {
    const { place, session } = await owner();
    await on.auth.organisations.invite(place, { name: 'Robin Hale', email: 'robin@harbour.example', role: 'viewer' });
    await on.auth.organisations.denied(place, 'Delete a workspace or a question');
    const { entries, more } = await on.auth.trail.read(place, {});
    expect(more).toBe(false);
    expect(entries.slice(0, 2)).toMatchObject([
      { text: 'Refused: Delete a workspace or a question', group: 'Refused', who: 'Marta Ellis', about: null },
      { text: 'Invited someone as Viewer', group: 'People', who: 'Marta Ellis', about: 'Robin Hale' },
    ]);
    expect(entries.at(-1)).toMatchObject({ seq: 1, prev: '0'.repeat(64) });
    const stored = await on.t.asAdmin(
      (a) => a`select * from churngrid.ledger_entries where chain = ${place.tenant.orgId}`,
    );
    for (const typed of ['Robin', 'Marta', 'harbour.example']) expect(JSON.stringify(stored)).not.toContain(typed);
    expect(await on.auth.trail.people(place)).toEqual({ people: [{ id: session.user.id, name: 'Marta Ellis' }] });
  });
  it('may begin later, but only where ChurnGrid itself has cleared it', async () => {
    const { place } = await owner();
    const { tenant } = place;
    await on.auth.organisations.denied(place, 'Delete a workspace or a question');
    await on.auth.organisations.denied(place, 'Delete a workspace or a question');
    /** Signs the entry before the newest, as it is now. */
    const sign = () =>
      on.t.db.withTenant(tenant, async (tx) => {
        const last = (await read(tx, {}, 2))[1];
        if (!last) throw new Error('Nothing was written');
        const text = beginning(tenant.orgId, last.seq, Buffer.from(last.hash, 'hex'));
        return { last, ...(await on.vault.mark(tx, tenant.orgId, text)) };
      });
    let { last, version, mark } = await sign();
    const keeper = connect(on.t.urls.privacy, { max: 1 });
    const clear = (seq: number) =>
      keeper.withTenant(tenant, (tx) => tx.execute(sql`select churngrid.ledger_clear(${seq}, ${version}, ${mark})`));
    await expect(clear(last.seq)).rejects.toMatchObject({
      cause: { message: 'Entries of the last 12 months stay' },
    });
    await ageTrail(on.t, tenant.orgId, 400);
    // Their fingerprints are others now, because the day is part of them
    ({ last, version, mark } = await sign());
    await clear(last.seq);
    expect(await on.auth.trail.check(place)).toMatchObject({ ok: true });
    await expect(clear(last.seq + 100)).rejects.toThrow();
    // As somebody could who has the database and not the key
    await ageTrail(on.t, tenant.orgId, 400);
    await clear(last.seq + 1);
    await keeper.close();
    expect(await on.auth.trail.check(place)).toMatchObject({
      ok: false,
      reason: 'Its oldest entries were not cleared by ChurnGrid',
    });
    const code = (work: Promise<unknown>) =>
      work.then(
        () => 'allowed',
        (e) => e.cause?.code ?? e.code,
      );
    expect(
      await code(
        on.t.db.withTenant(tenant, (tx) => tx.execute(sql`select churngrid.ledger_clear(1, ${version}, ${mark})`)),
      ),
    ).toBe('42501');
  });
  it('comes a page at a time', async () => {
    const { place } = await owner();
    for (let i = 0; i < 30; i++) await on.auth.organisations.denied(place, `thing ${i}`);
    const first = await on.auth.trail.read(place, { group: 'Refused' });
    expect(first.entries).toHaveLength(25);
    expect(first.more).toBe(true);
    const next = await on.auth.trail.read(place, { group: 'Refused', before: first.entries.at(-1)?.seq });
    expect(next.entries.map((e) => e.text)).toEqual([4, 3, 2, 1, 0].map((i) => `Refused: thing ${i}`));
    expect(next.more).toBe(false);
  });
  it('names a webhook by its host, and is still there without the keys to its address', async () => {
    const { place } = await owner();
    const { id } = await on.auth.organisations.addWorkspace(place, { name: 'UK clients', about: '' });
    const inside = (await on.auth.organisations.open(place, id)) as Place;
    const { tenant } = inside;
    const seal = (purpose: 'webhook.address' | 'webhook.secret', text: string) =>
      on.t.db.withTenant(tenant, (tx) => on.vault.seal(tx, tenant, purpose, text));
    const [address, secret] = [
      await seal('webhook.address', 'https://hooks.harbour.example/a-secret'),
      await seal('webhook.secret', 'x'),
    ];
    const hook = newId('webhook');
    await on.t.db.withTenant(tenant, async (tx) => {
      const where = { id: hook, orgId: tenant.orgId, workspaceId: id };
      await tx.insert(schema.webhooks).values({ ...where, address, secret, events: ['model.live'] });
      await append(tx, tenant, { type: 'hook.changed', text: 'Webhook added', ref: hook });
    });
    const newest = async () => (await on.auth.trail.read(inside, {})).entries[0];
    expect(await newest()).toMatchObject({ text: 'Webhook added', about: 'hooks.harbour.example' });
    await on.t.db.withTenant(place.tenant, (tx) => on.vault.destroy(tx, place.tenant));
    expect(await newest()).toMatchObject({ text: 'Webhook added', about: null });
  });
  it('is copied whole, however long, and the copy itself is written down without what was searched for', async () => {
    const { place } = await owner();
    await on.t.db.withTenant(place.tenant, async (tx) => {
      for (let i = 0; i < 2300; i++) await append(tx, place.tenant, { type: 'scores.run', text: `Run ${i}` });
    });
    const all = await lines(place);
    expect(all.length).toBeGreaterThan(2300);
    expect(all.map((e) => e.seq)).toEqual(Array.from({ length: all.length }, (_, i) => all.length - i));
    expect(await lines(place, { search: 'Run 229' })).toHaveLength(11);
    const [newest, before] = (await on.auth.trail.read(place, {})).entries;
    expect(newest).toMatchObject({ type: 'audit.copied', text: 'Copied 11 audit entries', detail: { searched: true } });
    expect(JSON.stringify(newest)).not.toContain('Run 229');
    expect(before?.text).toBe(`Copied ${all.length} audit entries`);
  });
  it('is checked against itself and against the copies outside', async () => {
    const { place, orgId } = await owner();
    expect(await on.auth.trail.check(place)).toMatchObject({ ok: true, outside: 'none' });
    await anchorAll(on.t.db, anchors);
    expect(await on.auth.trail.check(place)).toMatchObject({ ok: true, outside: 'same' });

    // Somebody with the whole database takes out the last entries that were copied, which leaves a chain that fits
    await on.t.asAdmin((a) => a`delete from churngrid.ledger_entries where chain = ${orgId} and seq > 2`);
    expect(await on.auth.trail.check(place)).toMatchObject({ ok: false, brokenAt: null, outside: 'changed' });
    await on.t.asAdmin((a) => a`update churngrid.ledger_entries set text = 'x' where chain = ${orgId} and seq = 1`);
    expect(await on.auth.trail.check(place)).toMatchObject({ ok: false, brokenAt: 1 });
    expect(await on.trail(orgId)).toContain('audit.checked: Checked the chain. Entry 1 does not fit');
  });
  it('is one for the organisation and one for each workspace, and no other organisation can open either', async () => {
    const [a, b] = [await owner(), await owner()];
    const { id } = await on.auth.organisations.addWorkspace(a.place, { name: 'UK clients', about: '' });
    const inside = (await on.auth.organisations.open(a.place, id)) as Place;
    await on.auth.organisations.denied(inside, 'something');
    expect((await on.auth.trail.read(inside, {})).entries.map((e) => e.text)).toEqual([
      'Refused: something',
      'Question added: Clients who may leave',
    ]);
    const [made] = (await on.auth.trail.read(a.place, { group: 'Settings' })).entries;
    expect(made).toMatchObject({ text: 'Workspace created', about: 'UK clients' });
    expect(await on.auth.organisations.open(b.place, id)).toBeUndefined();
    expect(await on.auth.organisations.open(a.place, 'x')).toBeUndefined();
  });
});
