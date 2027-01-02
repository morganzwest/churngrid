/** Deleting a workspace or an organisation: asking, cancelling, and what has to do with people once it goes (FR-157). */
import { newId } from '@churngrid/contract';
import { schema, sql } from '@churngrid/db';
import { check, read } from '@churngrid/ledger';
import { ACTOR } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Place } from '../src/index.ts';
import { start } from './start.ts';

const DAY = 86_400_000;
let on: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  on = await start();
});
afterAll(() => on?.t.stop());
beforeEach(() => on.pass(61));

const enter = async (session: Place['session'], orgId: string): Promise<Place> => {
  const place = await on.auth.organisations.enter(session, orgId, on.from());
  if (!place) throw new Error('Not in this organisation');
  return place;
};
/** Somebody with an organisation and two workspaces, who has just given a code. */
const owner = async () => {
  const who = await on.ready();
  const place = await enter(who.session, who.orgId);
  const made = async (name: string) => {
    const { id } = await on.auth.organisations.addWorkspace(place, { name, about: '' });
    const inside = await on.auth.organisations.open(place, id);
    if (!inside) throw new Error('No such workspace');
    return inside;
  };
  return { ...who, place, uk: await made('UK clients'), ireland: await made('Ireland') };
};
const listed = async (who: { session: Place['session']; orgId: string }) =>
  (await on.auth.organisations.list(who.session, on.from())).find((o) => o.id === who.orgId);
const told = async (place: Place) =>
  (await on.t.db.withTenant(place.tenant, (tx) => read(tx)))
    .filter((e) => /^(org|workspace)\.changed$/.test(e.type))
    .map((e) => e.text);
const inside = (place: Place) => ({ ...place.tenant, workspaceId: place.tenant.workspaceId ?? '' });
/** As the worker leaves it once the 30 days are over. */
const over = (orgId: string) =>
  on.t.asAdmin(
    (admin) => admin`update churngrid.deletions set asked_at = now() - interval '744 hours',
      due_at = now() - interval '24 hours', waited = ${30 * DAY}, removing_since = now() where org_id = ${orgId}`,
  );

describe('asking', () => {
  it('takes the exact name and a proof of who it is, and then closes only what was named', async () => {
    const who = await owner();
    const { closing } = on.auth;
    for (const [place, name] of [
      [who.uk, 'uk clients'],
      [who.uk, 'Ireland'],
      [who.uk, ''],
      [who.place, 'UK clients'],
    ] as const)
      expect((await on.fault(closing.ask(place, { name }))).faults).toMatchObject([{ field: 'name' }]);
    await closing.stillOpen(who.uk);

    await closing.ask(who.uk, { name: ' UK clients ' });
    expect((await on.fault(closing.stillOpen(who.uk))).message).toMatch(
      /^This workspace is closed, and will be deleted on \d+ \w+ \d{4}\./,
    );
    await closing.stillOpen(who.ireland);
    await closing.stillOpen(who.place);
    expect((await on.fault(closing.ask(who.uk, { name: 'UK clients' }))).message).toContain('already');
    const now = await listed(who);
    expect(now?.gone).toBeNull();
    expect(now?.workspaces.map((w) => [w.name, w.gone && Math.round((w.gone.getTime() - Date.now()) / DAY)])).toEqual([
      ['Ireland', null],
      ['UK clients', 30],
    ]);

    await closing.ask(who.place, { name: 'Harbour IT Support' });
    for (const place of [who.place, who.ireland, who.uk])
      expect((await on.fault(closing.stillOpen(place))).message).toMatch(/^This organisation is closed/);
  });
  it('is refused when nothing was proved for ten minutes, and nothing is closed', async () => {
    const who = await owner();
    on.pass(11);
    for (const [place, name] of [
      [who.uk, 'UK clients'],
      [who.place, 'Harbour IT Support'],
    ] as const) {
      expect((await on.fault(on.auth.closing.ask(place, { name }))).kind).toBe('again');
      await on.auth.closing.stillOpen(place);
    }
  });
  it('about the whole organisation is not for somebody who came through company sign-on', async () => {
    const who = await owner();
    const through = (place: Place) => ({ ...place, session: { ...place.session, through: who.orgId } });
    const refused = await on.fault(on.auth.closing.ask(through(who.place), { name: 'Harbour IT Support' }));
    expect(refused.message).toContain('You came in through company sign-on');
    await on.auth.closing.ask(through(who.uk), { name: 'UK clients' });
  });
  it('and cancelling are in the trail of the organisation, and in that of the workspace', async () => {
    const who = await owner();
    await on.auth.closing.ask(who.uk, { name: 'UK clients' });
    await on.auth.closing.cancel(who.uk);
    const both = [
      'Cancelled the deletion of the workspace. It is open again',
      'Asked for the workspace to be deleted in 30 days. It is closed until then',
    ];
    expect(await told(who.uk)).toEqual(both);
    expect(await told(who.place)).toEqual(both);
    expect(await told(who.ireland)).toEqual([]);
    await on.auth.closing.ask(who.place, { name: 'Harbour IT Support' });
    await on.auth.closing.cancel(who.place);
    expect((await told(who.place)).slice(0, 2)).toEqual([
      'Cancelled the deletion of the organisation. It is open again',
      'Asked for the organisation to be deleted in 30 days. It is closed until then',
    ]);
  });
});

describe('cancelling', () => {
  it('opens it again, once, and what was running there goes on from the queue', async () => {
    const who = await owner();
    const job = async (place: Place) => {
      const { orgId, workspaceId } = inside(place);
      const id = newId('job');
      await on.t.asAdmin(
        (admin) => admin`insert into churngrid.jobs
          (id, org_id, workspace_id, kind, actor, status, lease, lease_until, tries, started_at, run_after)
          values (${id}, ${orgId}, ${workspaceId}, 'look', '{}', 'running', 'worker', now() + interval '1 minute', 1, now(),
            now() - interval '20 days')`,
      );
      return id;
    };
    const [stopped, left] = [await job(who.uk), await job(who.ireland)];
    const state = (id: string) =>
      on.t.asAdmin(
        (admin) => admin`select status, lease, tries, run_after > now() - interval '1 minute' as fresh
          from churngrid.jobs where id = ${id}`,
      );
    await on.auth.closing.ask(who.uk, { name: 'UK clients' });
    expect(await state(stopped)).toMatchObject([{ status: 'waiting', lease: null, tries: 0 }]);
    expect(await state(left)).toMatchObject([{ status: 'running', lease: 'worker', tries: 1 }]);
    const claimed = () =>
      on.t.db.withoutTenant((tx) =>
        tx.execute<{ id: string }>(sql`select id from churngrid.job_claim(array['look'], 'another', 60, 5)`),
      );
    expect((await claimed()).map((j) => j.id)).not.toContain(stopped);

    await on.auth.closing.cancel(who.uk);
    await on.auth.closing.stillOpen(who.uk);
    expect((await on.fault(on.auth.closing.cancel(who.uk))).message).toContain('too late');
    // It does not count as late for the time in which nobody was to do it
    expect(await state(stopped)).toMatchObject([{ status: 'waiting', fresh: true }]);
    expect((await claimed()).map((j) => j.id)).toContain(stopped);
  });
  it('is over once the removal has begun, and then nobody opens it any more', async () => {
    const who = await owner();
    await on.auth.closing.ask(who.uk, { name: 'UK clients' });
    await over(who.orgId);
    expect((await on.fault(on.auth.closing.cancel(who.uk))).message).toContain('too late');
    expect(await on.auth.organisations.open(who.place, inside(who.uk).workspaceId)).toBeUndefined();
    expect((await listed(who))?.workspaces.map((w) => w.name)).toEqual(['Ireland']);
  });
});

describe('the end of an organisation', () => {
  const inBoth = async (to: string, userId: string) => {
    await on.t.asAdmin(
      (admin) => admin`insert into churngrid.memberships (org_id, user_id, role) values (${to}, ${userId}, 'viewer')`,
    );
  };
  const system = (orgId: string) => ({ orgId, actor: { ...ACTOR, kind: 'system', id: 'system' } as const });
  const sealedBy = async (userId: string) =>
    (await on.t.asAdmin((admin) => admin`select org_id from churngrid.authenticators where user_id = ${userId}`))[0]
      ?.org_id;

  it('takes the second step of whoever is in another one there first, and they still sign in', async () => {
    const staying = await owner();
    // Their app was set up in the organisation that goes, so its key is sealed with a key of that one
    const both = await on.ready();
    await inBoth(staying.orgId, both.session.user.id);
    expect(await sealedBy(both.session.user.id)).toBe(both.orgId);
    const place = await enter(both.session, both.orgId);
    await on.auth.closing.ask(place, { name: 'Harbour IT Support' });
    await over(both.orgId);
    await on.auth.closing.remove(system(both.orgId));

    expect(await sealedBy(both.session.user.id)).toBe(staying.orgId);
    const rest = await on.t.asAdmin(
      (admin) => admin`select 1 from churngrid.organisations where id = ${both.orgId}
        union all select 1 from churngrid.org_keys where org_id = ${both.orgId}
        union all select 1 from churngrid.ledger_entries where org_id = ${both.orgId}`,
    );
    expect(rest).toHaveLength(0);
    on.pass(2);
    const { session } = await on.signIn(both.email);
    const done = await on.give(session, on.code(both.key));
    expect(done.session.strength).toBe('full');
    expect((await on.auth.organisations.list(done.session, on.from())).map((o) => o.id)).toEqual([staying.orgId]);
    expect(await on.trail(staying.orgId)).toContain(
      'security.changed: Sealed the key of someone’s second step with a key of this organisation',
    );
    expect(await on.t.db.withTenant({ orgId: staying.orgId, actor: ACTOR }, (tx) => check(tx))).toMatchObject({
      ok: true,
    });
  });
  it('takes the accounts of whoever is in no other one, who can then begin again with the same email', async () => {
    const [who, other] = [await owner(), await owner()];
    await on.auth.closing.ask(who.place, { name: 'Harbour IT Support' });
    await over(who.orgId);
    await on.t.asAdmin((admin) => admin`delete from churngrid.workspaces where org_id = ${who.orgId}`);
    await on.auth.closing.remove(system(who.orgId));
    expect((await on.fault(on.signIn(who.email))).kind).toBe('refused');
    const left = await on.t.asAdmin((admin) => admin`select 1 from churngrid.users where id = ${who.session.user.id}`);
    expect(left).toHaveLength(0);
    await on.auth.signUp(
      { organisation: 'Harbour again', name: 'Marta Ellis', email: who.email, password: 'otter candle bridge 42' },
      on.from(),
    );
    const mail = (await on.post()).find((m) => m.to === who.email);
    await on.auth.confirm(mail?.text.match(/#(\S+)/)?.[1] ?? '', on.from());
    expect((await on.signIn(who.email)).session.strength).toBe('password');
    // Nobody else is touched
    expect((await listed(other))?.workspaces).toHaveLength(2);
    on.pass(2);
    expect((await on.give((await on.signIn(other.email)).session, on.code(other.key))).session.strength).toBe('full');
  });
  it('does not come before its 30 days are over, whoever asks', async () => {
    const who = await owner();
    await on.auth.closing.ask(who.place, { name: 'Harbour IT Support' });
    await expect(on.auth.closing.remove(system(who.orgId))).rejects.toThrow('not being removed');
    const gone = await on.t.db.withTenant(who.uk.tenant, (tx) => tx.delete(schema.workspaces).returning());
    expect(gone).toEqual([]);
    // All of it was taken back, the keys included
    on.pass(2);
    expect((await on.give((await on.signIn(who.email)).session, on.code(who.key))).session.strength).toBe('full');
  });
  it('makes no other one run the installation', async () => {
    const runs = async () =>
      (await on.t.asAdmin((admin) => admin`select id from churngrid.organisations where runs_installation`)).map(
        (o) => o.id,
      );
    const [who, next] = [await owner(), await owner()];
    expect(await runs()).toHaveLength(1);
    await on.t.asAdmin((admin) => admin`update churngrid.organisations set runs_installation = (id = ${who.orgId})`);
    expect((await listed(who))?.runs).toBe(true);
    await on.auth.closing.ask(who.place, { name: 'Harbour IT Support' });
    await over(who.orgId);
    await on.t.asAdmin((admin) => admin`delete from churngrid.workspaces where org_id = ${who.orgId}`);
    await on.auth.closing.remove(system(who.orgId));
    expect(await runs()).toEqual([]);
    expect((await listed(next))?.runs).toBe(false);
  });
});
