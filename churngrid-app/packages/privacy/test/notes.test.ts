/**
 * Going back to an earlier backup (issue 3). There are two copies of one database: the one that went on, where people are
 * erased, removed and shut out, and the backup from before that. The notes are in real storage.
 */
import { randomBytes } from 'node:crypto';
import { Auth, type Place } from '@churngrid/auth';
import { newId } from '@churngrid/contract';
import { connect, type Db, eq, schema, sql, type Tenant } from '@churngrid/db';
import { check, read } from '@churngrid/ledger';
import { connectStorage, type NoteName, NoteShelf, prepareBuckets } from '@churngrid/storage';
import {
  ACTOR,
  copyDatabase,
  makeMember,
  makeTenant,
  QUICK,
  startDatabase,
  startObjects,
  stopIfFails,
  type TestDatabase,
} from '@churngrid/testing';
import { LocalKey, Vault } from '@churngrid/vault';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NOTHING_OUTSIDE } from '../../auth/test/start.ts';
import { type CannotCompare, Notes, WentBack } from '../src/index.ts';

const { apiKeys, cameBack, deletions, goals, invitations, jobs, memberships, recordRequests, scimTokens, workspaces } =
  schema;
type Listed = NoteName & { name: string };
type On = Awaited<ReturnType<typeof on>>;
const vault = new Vault(new LocalKey(randomBytes(32)));
const s3 = connectStorage((await startObjects()).connection);
const closing: (() => Promise<void>)[] = [];

/** A worker on one of the databases, with a list of its own. */
async function on(t: TestDatabase, notes: { name: string; body: Buffer }[] = [], last?: number) {
  const id = randomBytes(6).toString('hex');
  const names = { files: `notes-files-${id}`, anchors: `notes-locked-${id}`, notes: `notes-${id}` };
  await prepareBuckets(s3, names);
  const shelf = new NoteShelf({ s3, bucket: names.notes });
  for (const { name, body } of notes) await shelf.put(name, body);
  if (last !== undefined) await shelf.setLast(last);
  const keeper = connect(t.urls.privacy, { max: 4 });
  const stop = async () => {
    await keeper.close();
    await t.stop();
  };
  const log: object[] = [];
  return {
    t,
    db: t.db,
    keeper,
    shelf,
    log,
    stop,
    notes: new Notes({ db: t.db, keeper, vault, shelf, log: (e) => log.push(e) }),
  };
}
/** The same on a copy of the backup, which is stopped if the rest does not start. */
async function onCopy(...rest: [notes?: { name: string; body: Buffer }[], last?: number]) {
  const t = await copyDatabase(backup);
  return stopIfFails([t], () => on(t, ...rest));
}
const wentBack = async (keeper: Db) =>
  (await keeper.withoutTenant((tx) => tx.execute<{ back: boolean }>(sql`select churngrid.went_back() as back`)))[0]
    ?.back;
const closed = async (db: Db, { orgId, workspaceId }: Required<Tenant>) =>
  (
    await db.withTenant({ orgId, actor: ACTOR }, (tx) =>
      tx.execute<{ closed: boolean }>(sql`select churngrid.closed(${orgId}, ${workspaceId}) as closed`),
    )
  )[0]?.closed;

let backup: TestDatabase;
let live: On;
let harbour: Required<Tenant>;
let tidewell: Required<Tenant>;
let fernhill: Required<Tenant>;
const place = {} as Record<'asked' | 'cancelled' | 'removed', Required<Tenant>>;
const people = {} as Record<'owner' | 'removed' | 'suspended' | 'again' | 'only' | 'later', string>;
const keys = {} as Record<'revoked' | 'replaced' | 'fine', string>;
const requests = {} as Record<'known' | 'inNew', string>;
let goal: string;
let token: string;
/** The whole list as it was when the database was lost, and how many of them the backup knew of. */
let all: { name: string; body: Buffer }[];
let highest: number;
let knew: number;

const addKey = async (t: TestDatabase, name: string) => {
  const id = newId('apiKey');
  await t.db.withTenant(harbour, (tx) =>
    tx.insert(apiKeys).values({
      ...{ id, orgId: harbour.orgId, workspaceId: harbour.workspaceId, person: people.owner, name },
      ...{ start: 'cg_123456789', hash: randomBytes(32), can: ['scores:read'], days: 90 },
      expiresAt: new Date(Date.now() + 90 * 86_400_000),
    }),
  );
  return id;
};
/** As the page Privacy leaves one that somebody has confirmed. */
const erase = async (db: Db, goalId: string, record: string, number: number) => {
  const id = newId('recordRequest');
  await db.withTenant(harbour, (tx) =>
    tx.insert(recordRequests).values({
      ...{ id, orgId: harbour.orgId, workspaceId: harbour.workspaceId, goalId, kind: 'erasure', state: 'waiting' },
      ...{ recordId: record, number, confirmedAt: new Date(), person: people.owner },
      alike: [{ id: `${record}-old`, name: 'Ada Example', places: [], same: true }],
    }),
  );
  return id;
};
const addGoal = async (db: Db) => {
  const id = newId('goal');
  await db.withTenant(harbour, (tx) =>
    tx.insert(goals).values({ id, orgId: harbour.orgId, workspaceId: harbour.workspaceId }),
  );
  return id;
};
const ask = (db: Db, { orgId, workspaceId }: Tenant) =>
  db.withTenant({ orgId, actor: ACTOR, ...(workspaceId ? { workspaceId } : {}) }, (tx) =>
    tx.execute(
      sql`insert into ${deletions} (org_id, workspace_id, person) values (${orgId}, ${workspaceId ?? null}, 'usr_test')`,
    ),
  );
/** As the worker leaves it once the 30 days are over. */
const over = (t: TestDatabase, id: string) =>
  t.asAdmin(
    (admin) => admin`update churngrid.deletions set asked_at = now() - interval '744 hours',
      due_at = now() - interval '24 hours', waited = 2592000000, removing_since = now()
      where coalesce(workspace_id, org_id) = ${id}`,
  );

beforeAll(async () => {
  backup = await startDatabase();
  closing.push(() => backup.stop());
  const { db } = backup;
  harbour = await makeTenant(db);
  tidewell = await makeTenant(db, 'Tidewell Payroll');
  fernhill = await makeTenant(db, 'Fernhill Gyms');
  for (const name of ['asked', 'cancelled', 'removed'] as const) {
    place[name] = { ...harbour, workspaceId: newId('workspace') };
    await db.withTenant({ orgId: harbour.orgId, actor: ACTOR }, (tx) =>
      tx.insert(workspaces).values({ id: place[name].workspaceId, orgId: harbour.orgId, name }),
    );
  }
  people.owner = await makeMember(backup, harbour.orgId, 'owner');
  for (const name of ['removed', 'suspended', 'again'] as const)
    people[name] = await makeMember(backup, harbour.orgId, 'analyst');
  people.only = await makeMember(backup, tidewell.orgId, 'owner');
  await makeMember(backup, fernhill.orgId, 'owner');
  goal = await addGoal(db);
  for (const name of ['revoked', 'replaced', 'fine'] as const) keys[name] = await addKey(backup, name);
  token = newId('directoryToken');
  await db.withTenant(harbour, (tx) =>
    tx.insert(scimTokens).values({ id: token, orgId: harbour.orgId, hash: randomBytes(32), prefix: 'cgscim' }),
  );
  await ask(db, place.cancelled);
  await db.withTenant(harbour, (tx) =>
    tx.insert(invitations).values({
      ...{ id: newId('invitation'), orgId: harbour.orgId, email: 'robin@harbour.example', name: 'Robin Hale' },
      ...{ role: 'admin', invitedBy: people.owner, expiresAt: new Date(Date.now() + 7 * 86_400_000) },
    }),
  );
  const first = await on(backup);
  await first.notes.write();
  knew = (await first.shelf.last()) ?? 0;
  const before = await listed(first.shelf);
  await first.keeper.close();
  await backup.db.close();

  // From here on the backup does not change any more
  live = await onCopy(before, knew);
  closing.push(live.stop);
  const { t } = live;
  requests.known = await erase(t.db, goal, 'C-1', 1);
  requests.inNew = await erase(t.db, await addGoal(t.db), 'C-2', 2);
  const inHarbour = <T>(work: Parameters<typeof t.db.withTenant<T>>[1]) => t.db.withTenant(harbour, work);
  await inHarbour((tx) => tx.delete(memberships).where(eq(memberships.userId, people.removed)));
  await inHarbour((tx) =>
    tx.update(memberships).set({ status: 'suspended' }).where(eq(memberships.userId, people.suspended)),
  );
  // Removed, and let in again: only the last word counts
  await inHarbour((tx) => tx.delete(memberships).where(eq(memberships.userId, people.again)));
  await inHarbour((tx) =>
    tx.insert(memberships).values({ orgId: harbour.orgId, userId: people.again, role: 'analyst' }),
  );
  // The only Owner of the backup has handed over since
  people.later = await makeMember(t, tidewell.orgId, 'owner');
  await t.db.withTenant(tidewell, (tx) => tx.delete(memberships).where(eq(memberships.userId, people.only)));
  await inHarbour((tx) => tx.update(apiKeys).set({ revokedAt: sql`now()` }).where(eq(apiKeys.id, keys.revoked)));
  await inHarbour((tx) =>
    tx
      .update(apiKeys)
      .set({ replacedAt: sql`now()`, expiresAt: sql`now() + interval '1 day'` })
      .where(eq(apiKeys.id, keys.replaced)),
  );
  await inHarbour((tx) => tx.delete(scimTokens).where(eq(scimTokens.id, token)));
  await ask(t.db, place.asked);
  await t.db.withTenant(place.cancelled, (tx) =>
    tx.delete(deletions).where(eq(deletions.workspaceId, place.cancelled.workspaceId)),
  );
  await ask(t.db, place.removed);
  await over(t, place.removed.workspaceId);
  await ask(t.db, { orgId: fernhill.orgId, actor: ACTOR });
  await over(t, fernhill.orgId);

  // The worker dies after it has written some of them, and before the database hears of it
  const spy = vi.spyOn(live.shelf, 'setLast').mockRejectedValueOnce(new Error('Storage did not answer'));
  await expect(live.notes.write()).rejects.toThrow('did not answer');
  spy.mockRestore();
  await live.notes.write();
  all = await listed(live.shelf);
  highest = (await live.shelf.last()) ?? 0;
});
afterAll(async () => {
  for (const close of closing) await close();
  s3.destroy();
});
async function listed(shelf: NoteShelf) {
  const found: { name: string; body: Buffer }[] = [];
  for (const { name } of await shelf.after(0)) found.push({ name, body: (await shelf.get(name)) ?? Buffer.from('') });
  return found;
}

describe('what is written down', () => {
  it('has every event once, without a gap, also after the worker died half way', async () => {
    const numbers = (await live.shelf.after(0)).map((n) => n.number);
    expect(numbers).toEqual(Array.from({ length: highest }, (_, i) => i + 1));
    expect(await live.t.asAdmin((admin) => admin`select 1 from churngrid.notes_waiting`)).toHaveLength(0);
    expect((await live.shelf.after(knew)).filter((n) => n.kind === 'erasure').map((n) => n.request)).toEqual([
      requests.known,
      requests.inNew,
    ]);
    expect(await wentBack(live.keeper)).toBe(false);
  });
  it('shows nothing of a person without the key of the organisation', () => {
    for (const { name, body } of all) {
      expect(name).not.toContain('usr_');
      for (const secret of ['C-1', 'C-2', 'Ada', people.removed, keys.revoked])
        expect(body.includes(secret)).toBe(false);
    }
  });
});

/** The backup, in a new place, with the list. Dropped after each test. */
const restored: On[] = [];
const restore = async (notes = all, last: number | undefined = highest) => {
  const it = await onCopy(notes, last);
  restored.push(it);
  // What PostgreSQL does by itself when it goes back: it begins another line of history
  await it.t.asAdmin((admin) => admin`update churngrid.notes_kept set line = '00000000'`);
  return it;
};
afterEach(async () => {
  for (const one of restored.splice(0)) await one.stop();
});
const found = ({ db }: On, tenant: Tenant) =>
  db.withTenant({ orgId: tenant.orgId, actor: ACTOR }, async (tx) =>
    (await tx.select().from(cameBack)).map((r) => `${r.kind} ${r.ref} ${r.what}`).sort(),
  );
const member = ({ db }: On, tenant: Tenant, id: string) =>
  db.withTenant(
    tenant,
    async (tx) => (await tx.select().from(memberships).where(eq(memberships.userId, id)))[0]?.status,
  );

describe('after a restore', () => {
  it('everything is closed until the two were compared', async () => {
    const it = await restore();
    expect(await wentBack(it.keeper)).toBe(true);
    expect(await closed(it.db, harbour)).toBe(true);
    await expect(it.notes.write()).rejects.toThrow(WentBack);
    await it.notes.compare();
    expect(await wentBack(it.keeper)).toBe(false);
    expect(await closed(it.db, harbour)).toBe(false);
  });
  it('a database that does not know that it went back finds out from the list', async () => {
    const it = await restore();
    await it.t.asAdmin((admin) => admin`update churngrid.notes_kept set line = churngrid.line_now()`);
    await it.db.withTenant(harbour, (tx) =>
      tx.update(apiKeys).set({ revokedAt: sql`now()` }).where(eq(apiKeys.id, keys.fine)),
    );
    await expect(it.notes.write()).rejects.toThrow(WentBack);
    expect(await closed(it.db, harbour)).toBe(true);
    // Nothing was written over what is there
    expect((await it.shelf.after(0)).map((n) => n.name)).toEqual(all.map((n) => n.name));
  });

  it('whoever was erased since is erased again, under the same request', async () => {
    const it = await restore();
    expect(await it.notes.compare()).toMatchObject({ back: true, unread: 0, erasures: 2 });
    await it.db.withTenant(harbour, async (tx) => {
      const rows = await tx.select().from(recordRequests);
      expect(rows).toMatchObject([
        { id: requests.known, state: 'waiting', recordId: 'C-1', number: 1, goalId: goal, person: people.owner },
      ]);
      // The other IDs of the same person too, and no name
      expect(rows[0]?.alike).toMatchObject([{ id: 'C-1-old', same: true, name: null }]);
      expect(await tx.select({ kind: jobs.kind, refs: jobs.refs, status: jobs.status }).from(jobs)).toEqual([
        { kind: 'erase', refs: { request: requests.known }, status: 'waiting' },
      ]);
      const trail = (await read(tx)).map((e) => e.text);
      expect(trail).toContain('ERA-001 is being done again. ChurnGrid went back to a backup from before that');
      expect(trail.join()).not.toContain('C-1');
    });
    // The question of the other one was made after the backup, so a person has to see to it
    expect(await found(it, harbour)).toContain(`erasure ${requests.inNew} no-question`);
  });

  it('whoever was shut out since does not get in, and the last Owner stays', async () => {
    const it = await restore();
    expect(await it.notes.compare()).toMatchObject({ members: 3, keys: 2, tokens: 1 });
    expect(await member(it, harbour, people.removed)).toBe('suspended');
    expect(await member(it, harbour, people.suspended)).toBe('suspended');
    expect(await member(it, harbour, people.again)).toBe('active');
    expect(await member(it, tidewell, people.only)).toBe('active');
    await it.db.withTenant(harbour, async (tx) => {
      const states = new Map((await tx.select().from(apiKeys)).map((k) => [k.id, k]));
      expect(states.get(keys.revoked)?.revokedAt).not.toBeNull();
      expect(states.get(keys.replaced)?.replacedAt).not.toBeNull();
      expect(states.get(keys.replaced)?.expiresAt.getTime()).toBeLessThan(Date.now() + 2 * 86_400_000);
      expect(states.get(keys.fine)).toMatchObject({ revokedAt: null, replacedAt: null });
      expect((await tx.select().from(scimTokens))[0]?.heldAt).not.toBeNull();
    });
    expect(await found(it, harbour)).toEqual(
      [
        `erasure ${requests.inNew} no-question`,
        `key ${keys.replaced} replaced`,
        `key ${keys.revoked} revoked`,
        `member ${people.removed} removed`,
        `member ${people.suspended} suspended`,
        `token ${token} removed`,
      ].sort(),
    );
    expect(await found(it, tidewell)).toEqual([`member ${people.only} removed`]);
    for (const tenant of [harbour, tidewell, fernhill])
      await it.db.withTenant({ orgId: tenant.orgId, actor: ACTOR }, async (tx) =>
        expect(await check(tx)).toMatchObject({ ok: true }),
      );
  });

  it('a removed Owner is out before they could do anything, and the other Owner stays', async () => {
    const it = await restore();
    // In the backup both are Owners. Only the other one was left when ChurnGrid went back to it
    await it.t.asAdmin(
      (admin) => admin`update churngrid.memberships set role = 'owner' where user_id = ${people.removed}`,
    );
    const from = { address: '198.51.100.1', agent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0' };
    const { organisations } = new Auth({
      ...{ db: it.db, vault, outside: NOTHING_OUTSIDE, address: 'https://churngrid.example' },
      ...{ breached: async () => false, passwordCost: QUICK },
    });
    const enter = (id: string) =>
      organisations.enter(
        { id: 'ses_test', through: null, provedAt: new Date(), strength: 'full', user: { id } } as Place['session'],
        harbour.orgId,
        from,
      );
    for (const id of [people.removed, people.owner])
      await expect(enter(id)).rejects.toThrow('went back to an earlier backup');
    await it.notes.compare();
    expect(await enter(people.removed)).toBeUndefined();
    expect(await enter(people.owner)).toMatchObject({ role: 'owner' });
  });

  it('no invitation from before lets anybody in, until an Owner sends it again', async () => {
    const it = await restore();
    await it.notes.compare();
    const [one] = await it.db.withTenant(harbour, (tx) => tx.select().from(invitations));
    expect(one?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    // It is about the organisation, so it is not in the trail of a workspace
    const trail = await it.db.withTenant({ orgId: harbour.orgId, actor: ACTOR }, (tx) => read(tx));
    expect(trail.map((e) => e.text).join()).toContain('Ended the links of all open invitations (1)');
  });

  it('a deletion is where it was: asked for, cancelled, or going on for good', async () => {
    const it = await restore();
    expect(await it.notes.compare()).toMatchObject({ deletions: 4 });
    const now = await it.t.asAdmin(
      (admin) => admin`select coalesce(workspace_id, org_id) as id, removing_since is not null as removing,
        due_at > now() + interval '29 days' as later from churngrid.deletions order by 1`,
    );
    expect(now).toHaveLength(3);
    expect(now).toEqual(
      expect.arrayContaining([
        // Nobody could cancel it while ChurnGrid was away, so it has all of its days again
        { id: place.asked.workspaceId, removing: false, later: true },
        { id: place.removed.workspaceId, removing: true, later: false },
        { id: fernhill.orgId, removing: true, later: false },
      ]),
    );
    expect(await closed(it.db, place.cancelled)).toBe(false);
    const due = await it.keeper.withoutTenant((tx) =>
      tx.execute<{ id: string }>(sql`select coalesce(workspace_id, org_id) as id from churngrid.deletions_over()`),
    );
    expect(due.map((d) => d.id).sort()).toEqual([place.removed.workspaceId, fernhill.orgId].sort());
  });

  it('comparing twice, or dying in the middle of it, does nothing twice', async () => {
    const it = await restore();
    const spy = vi.spyOn(it.shelf, 'setLast').mockRejectedValueOnce(new Error('Storage did not answer'));
    await expect(it.notes.compare()).rejects.toThrow('did not answer');
    spy.mockRestore();
    expect(await closed(it.db, harbour)).toBe(true);
    const before = await found(it, harbour);
    expect(await it.notes.compare()).toMatchObject({ back: true, erasures: 0, members: 0, keys: 0, tokens: 0 });
    expect(await found(it, harbour)).toEqual(before);
    expect(await it.db.withTenant(harbour, (tx) => tx.$count(jobs))).toBe(1);
    expect(await it.notes.compare()).toMatchObject({ back: false });
    // What it did itself is in the list too, so that another restore undoes none of it
    await it.notes.write();
    expect(await it.shelf.last()).toBeGreaterThan(highest);
  });

  it('what happened in this database before it was compared, and is newer, counts', async () => {
    const it = await restore();
    await it.db.withTenant(harbour, (tx) => tx.delete(memberships).where(eq(memberships.userId, people.suspended)));
    await it.notes.compare();
    expect(await member(it, harbour, people.suspended)).toBeUndefined();
    expect(await found(it, harbour)).not.toContain(`member ${people.suspended} suspended`);
  });
});

describe('when the list is not whole', () => {
  /** Nothing is done, and nothing runs, until somebody says so. */
  const held = async (it: On, why: CannotCompare['why']) => {
    await expect(it.notes.compare()).rejects.toMatchObject({ name: 'CannotCompare', why });
    expect(await closed(it.db, harbour)).toBe(true);
    expect(await found(it, harbour)).toEqual([]);
    expect(await it.db.withTenant(harbour, (tx) => tx.$count(recordRequests))).toBe(0);
  };
  const isOf = (kind: string) => (one: { name: string }) => one.name.includes(`.${kind}`);

  it.each<[string, () => [typeof all, number | undefined]]>([
    ['one in the middle is gone', () => [all.filter((n) => !isOf('erasure')(n)), highest]],
    ['the newest is gone', () => [all.slice(0, -1), highest]],
    ['all of it is gone', () => [[], undefined]],
  ])('it holds when %s', async (_, what) => {
    const [notes, last] = what();
    const it = await onCopy(notes, last);
    restored.push(it);
    await it.t.asAdmin((admin) => admin`update churngrid.notes_kept set line = '00000000'`);
    await held(it, 'missing');
  });
  it('it holds when a restore found no list at all, until somebody says to go on', async () => {
    const it = await restore();
    await it.shelf.setMissing(true);
    await held(it, 'missing');
    await it.notes.compare({ anyway: true });
    expect(await it.shelf.isMissing()).toBe(false);
    expect(await it.notes.compare()).toMatchObject({ back: false });
  });
  it('it holds when one was changed, or has the name of another', async () => {
    const at = all.findIndex(isOf('member-removed'));
    const [one, other] = [all[at], all.find(isOf('member-suspended'))];
    if (!one || !other) throw new Error('These notes were not written');
    const changed = Buffer.from(one.body);
    changed[changed.length - 1] = (changed[changed.length - 1] ?? 0) ^ 1;
    for (const body of [changed, other.body]) {
      const it = await restore(all.with(at, { name: one.name, body }));
      await held(it, 'unreadable');
    }
  });

  it('whoever runs it can go on with the rest, and every Owner is told what to check', async () => {
    const it = await restore(all.filter((n) => !isOf('token-closed')(n)));
    await held(it, 'missing');
    expect(await it.notes.compare({ anyway: true })).toMatchObject({ back: true, erasures: 2, members: 3, tokens: 0 });
    expect(await closed(it.db, harbour)).toBe(false);
    for (const tenant of [harbour, tidewell]) expect(await found(it, tenant)).toContain(`notes ${tenant.orgId} lost`);
    const trail = await it.db.withTenant({ orgId: tidewell.orgId, actor: ACTOR }, (tx) => read(tx));
    expect(trail.map((e) => e.text).join()).toContain('could not be read in full');
    await it.notes.write();
  });
  it('an empty list takes nothing away from a database that did not go back', async () => {
    const it = await onCopy();
    restored.push(it);
    expect(await it.notes.compare()).toMatchObject({ back: false });
    expect(it.log).toEqual([{ event: 'notes-gone', last: knew, found: null }]);
    expect(await it.shelf.last()).toBe(knew);
  });
});

describe('what an Owner decides', () => {
  const owner = (tenant: Tenant, id: string, through: string | null = null, provedAt = new Date()) =>
    ({
      tenant: { orgId: tenant.orgId, actor: { kind: 'person', id, route: 'Console', address: null } },
      role: 'owner',
      session: { id: 'ses_test', through, provedAt, strength: 'full', user: { id } },
    }) as unknown as Place;
  const deciding = ({ db }: On) =>
    new Auth({
      ...{ db, vault, outside: NOTHING_OUTSIDE, address: 'https://churngrid.example' },
      ...{ breached: async () => false, passwordCost: QUICK },
    }).cameBack;

  it('sees what came back, and keeps all of it out with one press', async () => {
    const it = await restore();
    await it.notes.compare();
    const [cb, marta] = [deciding(it), owner(harbour, people.owner)];
    const { found: seen } = await cb.list(marta);
    expect(seen.map((i) => i.kind).sort()).toEqual(['erasure', 'key', 'key', 'member', 'member', 'token']);
    expect(seen.every((i) => !i.open)).toBe(true);
    expect(seen.find((i) => i.kind === 'erasure')).toMatchObject({ name: 'ERA-002', erase: { record: 'C-2' } });
    expect(await cb.apply(marta)).toEqual({ left: 0 });
    expect((await cb.list(marta)).found.map((i) => i.kind)).toEqual(['erasure']);
    expect(await member(it, harbour, people.removed)).toBeUndefined();
    expect(await member(it, harbour, people.suspended)).toBe('suspended');
    expect(await it.db.withTenant(harbour, (tx) => tx.$count(scimTokens))).toBe(0);
    await cb.decide(marta, { kind: 'erasure', id: requests.inNew, back: false });
    expect((await cb.list(marta)).found).toEqual([]);
    await expect(cb.decide(marta, { kind: 'erasure', id: requests.inNew, back: false })).rejects.toThrow('already');
  });
  it('lets one in again, and a key with the days that it had', async () => {
    const it = await restore();
    await it.notes.compare();
    const [cb, marta] = [deciding(it), owner(harbour, people.owner)];
    await cb.decide(marta, { kind: 'member', id: people.removed, back: true });
    await cb.decide(marta, { kind: 'key', id: keys.replaced, back: true });
    await cb.decide(marta, { kind: 'token', id: token, back: true });
    expect(await member(it, harbour, people.removed)).toBe('active');
    await it.db.withTenant(harbour, async (tx) => {
      const [key] = await tx.select().from(apiKeys).where(eq(apiKeys.id, keys.replaced));
      expect(key).toMatchObject({ revokedAt: null, replacedAt: null });
      expect(key?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 80 * 86_400_000);
      expect((await tx.select().from(scimTokens))[0]?.heldAt).toBeNull();
    });
  });
  it('cannot remove the last Owner, who stays on the list', async () => {
    const it = await restore();
    await it.notes.compare();
    const [cb, only] = [deciding(it), owner(tidewell, people.only)];
    expect((await cb.list(only)).found).toMatchObject([{ kind: 'member', id: people.only, open: true }]);
    expect(await cb.apply(only)).toEqual({ left: 1 });
    expect(await member(it, tidewell, people.only)).toBe('active');
  });
  it('changes nothing without a proof of who it is, or through company sign-on', async () => {
    const it = await restore();
    await it.notes.compare();
    const before = await found(it, harbour);
    const cb = deciding(it);
    const old = owner(harbour, people.owner, null, new Date(Date.now() - 11 * 60_000));
    await expect(cb.apply(old)).rejects.toMatchObject({ kind: 'again' });
    await expect(cb.decide(old, { kind: 'key', id: keys.revoked, back: true })).rejects.toMatchObject({
      kind: 'again',
    });
    await expect(cb.apply(owner(harbour, people.owner, harbour.orgId))).rejects.toThrow('company sign-on');
    expect(await found(it, harbour)).toEqual(before);
  });
});

it('a note of one organisation does not open with the key of another', async () => {
  const it = await restore();
  const [one] = (await it.shelf.after(0)).filter((n: Listed) => n.org === harbour.orgId && n.number > knew);
  const body = one && (await it.shelf.get(one.name));
  if (!one || !body) throw new Error('There is no such note');
  await it.shelf.remove([one.name]);
  await it.shelf.put(one.name.replace(harbour.orgId, tidewell.orgId), body);
  await expect(it.notes.compare()).rejects.toMatchObject({ why: 'unreadable' });
});
