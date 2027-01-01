import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schema, type Tenant } from '@churngrid/db';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CannotDo,
  cancel,
  enqueue,
  type Handler,
  hurry,
  job,
  late,
  NotYet,
  TryAgain,
  Worker,
  type WorkerLog,
  type WorkerOptions,
} from '../src/index.ts';

let t: TestDatabase;
let tenant: Required<Tenant>;
const workers: Worker[] = [];
const log: WorkerLog[] = [];
beforeAll(async () => {
  t = await startDatabase();
});
afterAll(() => t?.stop());
beforeEach(async () => {
  tenant = await makeTenant(t.db);
  log.length = 0;
});
afterEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.stop()));
  await t.asAdmin((admin) => admin`truncate churngrid.jobs, churngrid.schedules`);
});
const work = (handlers: Record<string, Handler>, options: Partial<WorkerOptions> = {}) => {
  const worker = new Worker({
    db: t.db,
    handlers,
    pollMs: 20,
    againMs: 10,
    leaseSeconds: 2,
    log: (entry) => log.push(entry),
    ...options,
  }).start();
  workers.push(worker);
  return worker;
};
const add = (kind: string, more: Partial<Parameters<typeof enqueue>[2]> = {}, who = tenant) =>
  t.db.withTenant(who, (tx) => enqueue(tx, who, { kind, ...more }));
const see = (id: string, who = tenant) => t.db.withTenant(who, (tx) => job(tx, id));
const ends = (id: string, status: string, who = tenant) =>
  expect.poll(async () => (await see(id, who))?.status, { timeout: 15_000, interval: 25 }).toBe(status);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const renamed = (name: string) => t.db.withTenant(tenant, (tx) => tx.update(schema.workspaces).set({ name }));
const nameNow = async () => (await t.db.withTenant(tenant, (tx) => tx.select().from(schema.workspaces)))[0]?.name;

describe('a job', () => {
  it('runs for its own tenant and as the person who asked', async () => {
    let seen: unknown;
    work({
      look: {
        async run({ tenant: who, refs }) {
          const rows = await t.db.withTenant(who, (tx) => tx.select().from(schema.workspaces));
          seen = { rows: rows.map((r) => r.id), refs, actor: who.actor };
          return { result: { ok: true } };
        },
      },
    });
    const id = await add('look', { refs: { source: 'src_1' } });
    await ends(id, 'done');
    expect(seen).toEqual({ rows: [tenant.workspaceId], refs: { source: 'src_1' }, actor: tenant.actor });
    expect(await see(id)).toMatchObject({ progress: 100, result: { ok: true }, lease: null, tries: 1 });
  });
  it('is added once for the same key, and not at all if the transaction fails', async () => {
    const ids = await Promise.all(Array.from({ length: 10 }, () => add('look', { requestKey: 'monday' })));
    expect(new Set(ids).size).toBe(1);
    expect(await add('look', { requestKey: 'tuesday' })).not.toBe(ids[0]);
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    expect(await add('look', { requestKey: 'monday' }, other)).not.toBe(ids[0]);
    await expect(
      t.db.withTenant(tenant, async (tx) => {
        await enqueue(tx, tenant, { kind: 'look', requestKey: 'undone' });
        throw new Error('undo');
      }),
    ).rejects.toThrow('undo');
    expect(await t.db.withTenant(tenant, (tx) => tx.select().from(schema.jobs))).toHaveLength(2);
  });
  it('cannot be seen, stopped or given to another tenant', async () => {
    const id = await add('look');
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    expect(await see(id, other)).toBeUndefined();
    expect(await t.db.withTenant(other, (tx) => cancel(tx, id))).toBe(false);
    await expect(t.db.withTenant(other, (tx) => enqueue(tx, tenant, { kind: 'look' }))).rejects.toThrow();
    expect((await see(id))?.status).toBe('waiting');
  });
  it('saves its result and its ending together, or neither', async () => {
    let tries = 0;
    work({
      save: {
        async run() {
          tries++;
          return {
            save: async (tx) => {
              await tx.update(schema.workspaces).set({ name: `saved ${tries}` });
              if (tries === 1) throw new Error('the database went away');
            },
          };
        },
      },
    });
    const id = await add('save');
    await ends(id, 'done');
    expect([tries, await nameNow()]).toEqual([2, 'saved 2']);
  });
});

describe('when something goes wrong', () => {
  it('tries again a few times, then says so without repeating the error', async () => {
    let tries = 0;
    const endings: unknown[] = [];
    work({
      bad: {
        async run() {
          tries++;
          throw new TypeError('row 7 of Harbour IT Support is broken');
        },
        async stopped(_, who, how, problem) {
          endings.push([who.workspaceId, how, problem]);
        },
      },
    });
    const id = await add('bad');
    await ends(id, 'failed');
    expect(tries).toBe(3);
    const { problem } = (await see(id)) ?? {};
    expect(problem).toMatch(/^Something went wrong on our side/);
    expect(endings).toEqual([[tenant.workspaceId, 'failed', problem]]);
    expect(log.map((l) => l.event)).toEqual(['again', 'again', 'failed']);
    expect(JSON.stringify(log)).not.toContain('Harbour');
  });
  it('waits a minute, four and sixteen for something outside, and leaves the words to whoever knows them', async () => {
    const endings: unknown[] = [];
    work(
      {
        away: {
          run: async () => {
            throw new TryAgain('nobody answers');
          },
          stopped: async (_, __, how, problem) => void endings.push([how, problem]),
        },
      },
      // As it is in use
      { againMs: 5000 },
    );
    const id = await add('away', { mostTries: 4 });
    for (const [n, seconds] of [60, 240, 960].entries()) {
      await expect.poll(async () => (await see(id))?.tries, { timeout: 5000 }).toBe(n + 1);
      await ends(id, 'waiting');
      const left = ((await see(id))?.runAfter.getTime() ?? 0) - Date.now();
      expect(left / 1000).toBeGreaterThan(seconds - 10);
      expect(left / 1000).toBeLessThanOrEqual(seconds + 1);
      expect(endings).toEqual([]);
      // Somebody does not want to wait. Nobody else can say so
      expect(await t.db.withTenant(await makeTenant(t.db, 'Tidewell Payroll'), (tx) => hurry(tx, id))).toBe(false);
      expect(await t.db.withTenant(tenant, (tx) => hurry(tx, id))).toBe(true);
    }
    await ends(id, 'failed');
    expect(endings).toEqual([['failed', null]]);
    expect(await t.db.withTenant(tenant, (tx) => hurry(tx, id))).toBe(false);
  });
  it('does not try again when it could not help', async () => {
    let tries = 0;
    work({
      never: {
        async run() {
          tries++;
          throw new CannotDo('The table has no dates.');
        },
      },
    });
    const id = await add('never');
    await ends(id, 'failed');
    expect([tries, (await see(id))?.problem]).toEqual([1, 'The table has no dates.']);
  });
  it('waits for a place as often as it takes, and still has all its tries', async () => {
    let asked = 0;
    work({
      look: {
        async run() {
          asked++;
          if (asked <= 6) throw new NotYet();
          if (asked <= 8) throw new Error('A real fault');
          return {};
        },
      },
    });
    const id = await add('look', { mostTries: 3 });
    await ends(id, 'done');
    expect(asked).toBe(9);
    expect((await see(id))?.tries).toBe(3);
  });
  it('loses nothing when the worker is killed in the middle', async () => {
    const notes = join(mkdtempSync(join(tmpdir(), 'churngrid-queue-')), 'notes');
    const id = await add('long');
    const doomed = spawn(process.execPath, [join(import.meta.dirname, 'dies.ts'), t.urls.app, notes], {
      stdio: 'inherit',
    });
    await expect
      .poll(() => existsSync(notes) && readFileSync(notes, 'utf8'), { timeout: 15_000 })
      .toContain('second started');
    doomed.kill('SIGKILL');
    await new Promise((done) => doomed.once('exit', done));
    expect((await see(id))?.status).toBe('running');

    const ran: string[] = [];
    work({
      long: {
        async run(w) {
          const first = await w.stage('first', async () => {
            ran.push('first');
            return 'again';
          });
          const second = await w.stage('second', async () => {
            ran.push('second');
            return 2;
          });
          return { result: [first, second] };
        },
      },
    });
    await ends(id, 'done');
    // The finished part was kept from the worker that died, and only the unfinished one was done again
    expect(ran).toEqual(['second']);
    expect(await see(id)).toMatchObject({ result: ['kept', 2], tries: 2 });
  });
  it('gives up on a job that kills every worker', async () => {
    const id = await add('deadly');
    await t.asAdmin(
      (admin) => admin`update churngrid.jobs set tries = 3, status = 'running', lease = 'gone', lease_until = now()`,
    );
    let ran = false;
    work({
      deadly: {
        async run() {
          ran = true;
          return {};
        },
      },
    });
    await ends(id, 'failed');
    expect(ran).toBe(false);
  });
  it('a worker that lost its lease cannot write over the one that took it', async () => {
    let let_go = () => {};
    const held = new Promise<void>((done) => {
      let_go = done;
    });
    let first = true;
    const handler: Handler = {
      async run() {
        if (!first)
          return {
            result: 'second worker',
            save: async (tx) => void (await tx.update(schema.workspaces).set({ name: 'second' })),
          };
        first = false;
        await held;
        return {
          result: 'first worker',
          save: async (tx) => void (await tx.update(schema.workspaces).set({ name: 'first' })),
        };
      },
    };
    work({ slow: handler }, { leaseSeconds: 600 });
    const id = await add('slow');
    await expect.poll(async () => (await see(id))?.status).toBe('running');
    // As if this machine had been frozen for longer than its lease
    await t.asAdmin((admin) => admin`update churngrid.jobs set lease_until = now() - interval '1 second'`);
    work({ slow: handler });
    await ends(id, 'done');
    let_go();
    await expect.poll(() => log.map((l) => l.event)).toContain('lost');
    expect([(await see(id))?.result, await nameNow()]).toEqual(['second worker', 'second']);
  });
});

describe('stopping', () => {
  it('a job that waits ends at once', async () => {
    const id = await add('look');
    expect(await t.db.withTenant(tenant, (tx) => cancel(tx, id))).toBe(true);
    expect((await see(id))?.status).toBe('cancelled');
    expect(await t.db.withTenant(tenant, (tx) => cancel(tx, id))).toBe(false);
  });
  it('a job that runs is told, and saves nothing', async () => {
    await renamed('before');
    work({
      slow: {
        run: ({ signal }) =>
          new Promise((done) =>
            signal.addEventListener('abort', () =>
              done({ save: async (tx) => void (await tx.update(schema.workspaces).set({ name: 'after' })) }),
            ),
          ),
      },
    });
    const id = await add('slow');
    await expect.poll(async () => (await see(id))?.status).toBe('running');
    await t.db.withTenant(tenant, (tx) => cancel(tx, id));
    await ends(id, 'cancelled');
    expect(await nameNow()).toBe('before');
  });
  it('a worker that is asked to stop gives its job back', async () => {
    const handler: Handler = {
      run: ({ signal }) =>
        new Promise((_, fail) => signal.addEventListener('abort', () => fail(new Error('stopping')))),
    };
    const worker = work({ slow: handler });
    const id = await add('slow');
    await expect.poll(async () => (await see(id))?.status).toBe('running');
    await worker.stop();
    expect(await see(id)).toMatchObject({ status: 'waiting', lease: null });
  });
  it('a job that is given back more often than it may be tried still has all its tries', async () => {
    const held: Handler = {
      run: ({ signal }) =>
        new Promise((_, fail) => signal.addEventListener('abort', () => fail(new Error('stopping')))),
    };
    const id = await add('slow', { mostTries: 3 });
    for (let restarts = 0; restarts < 5; restarts++) {
      const worker = work({ slow: held });
      await expect.poll(async () => (await see(id))?.status).toBe('running');
      await worker.stop();
      expect(await see(id)).toMatchObject({ status: 'waiting', lease: null, tries: 0 });
    }
    let ran = 0;
    work({
      slow: {
        async run() {
          ran++;
          if (ran < 3) throw new Error('A real fault');
          return {};
        },
      },
    });
    await ends(id, 'done');
    expect([ran, (await see(id))?.tries]).toEqual([3, 3]);
  });
});

describe('sharing', () => {
  it('one busy organisation does not hold up another, or go past its share', async () => {
    const other = await makeTenant(t.db, 'Tidewell Payroll');
    const order: string[] = [];
    let now = 0;
    let most = 0;
    for (let i = 0; i < 12; i++) await add('busy');
    const small = await add('busy', {}, other);
    const handler: Handler = {
      async run({ tenant: who }) {
        order.push(who.orgId === other.orgId ? 'small' : 'busy');
        const busy = who.orgId === tenant.orgId;
        if (busy) most = Math.max(most, ++now);
        await wait(60);
        if (busy) now--;
        return {};
      },
    };
    work({ busy: handler }, { atOnce: 4, share: 2 });
    work({ busy: handler }, { atOnce: 4, share: 2 });
    await ends(small, 'done', other);
    expect(order.indexOf('small')).toBeLessThan(3);
    await expect.poll(() => order.length, { timeout: 10_000 }).toBe(13);
    expect(most).toBe(2);
  });
  it('one organisation trains one version at a time, and does its other work meanwhile', async () => {
    let now = 0;
    let most = 0;
    let beside = false;
    const train: Handler = {
      async run() {
        most = Math.max(most, ++now);
        await wait(150);
        now--;
        return {};
      },
    };
    const check: Handler = {
      async run() {
        beside ||= now > 0;
        return {};
      },
    };
    const trainings = [await add('train'), await add('train'), await add('train')];
    await add('check');
    work({ train, check }, { atOnce: 4, share: 2 });
    for (const id of trainings) await ends(id, 'done');
    expect(most).toBe(1);
    expect(beside).toBe(true);
  });
});

it('that waits for long is counted for whoever runs the installation', async () => {
  for (const kind of ['train', 'train', 'sync', 'score']) await add(kind);
  let asked = 0;
  const busy = {
    run: async () => {
      asked++;
      throw new NotYet();
    },
  };
  work({ read: busy }, { againMs: 60_000 });
  const read = await add('read');
  await expect.poll(() => asked).toBe(1);
  await ends(read, 'waiting');
  await t.asAdmin(async (admin) => {
    await admin`update churngrid.jobs set run_after = now() - interval '40 minutes' where kind = 'train'`;
    await admin`update churngrid.jobs set run_after = now() - interval '14 minutes' where kind = 'sync'`;
    // Tried first long ago and again just now, because there was never a free place
    await admin`update churngrid.jobs set started_at = now() - interval '3 hours' where kind = 'read'`;
  });
  expect((await late(t.db)).map((one) => ({ ...one }))).toEqual([
    { kind: 'read', jobs: 1, minutes: 180 },
    { kind: 'train', jobs: 2, minutes: 40 },
  ]);
});

describe('schedules', () => {
  it('run once each time, however many workers there are, and try again after a failure', async () => {
    let good = 0;
    let bad = 0;
    const all = {
      anchor: { everySeconds: 3600, run: async () => void good++ },
      broken: {
        everySeconds: 3600,
        run: async () => {
          bad++;
          throw new Error('no');
        },
      },
    };
    for (let i = 0; i < 3; i++) work({}, { schedules: all });
    await expect.poll(() => [good, bad]).toEqual([1, 1]);
    await wait(200);
    expect([good, bad]).toEqual([1, 1]);
    const due = await t.asAdmin(
      (admin) =>
        admin`select name, round(extract(epoch from due_at - now()) / 60)::int as minutes from churngrid.schedules order by name`,
    );
    expect(due.map((d) => ({ ...d }))).toEqual([
      { name: 'anchor', minutes: 60 },
      { name: 'broken', minutes: 1 },
    ]);
  });
});
