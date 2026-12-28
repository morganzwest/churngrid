/** Columns of a file that come, go, get another name or hold something else (FR-46, FR-47). */
import { newId } from '@churngrid/contract';
import { eq, schema } from '@churngrid/db';
import { Notifications } from '@churngrid/notifications';
import type { Worker } from '@churngrid/queue';
import { makeMember } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Decision } from '../src/index.ts';
import {
  answer,
  everything,
  fault,
  looked,
  type Started,
  send,
  settled,
  somebody,
  start,
  trail,
  type Workspace,
} from './start.ts';

let s: Started;
let worker: Worker;
let who: Workspace;
beforeAll(async () => {
  s = await start();
  worker = s.work();
});
afterAll(async () => {
  await worker?.stop();
  await s?.stop();
});
beforeEach(async () => {
  who = await somebody(s.t.db);
});

const HEAD = 'client_id,name,seats,joined';
const ROWS = Array.from({ length: 40 }, (_, i) => `C-${i},Company ${i},${(i * 7) % 31},${(i % 28) + 1}/03/2025`);
const csv = (head = HEAD, rows = ROWS) => Buffer.from([head, ...rows].join('\n'));
const cells = (change: (c: string[]) => string[]) => ROWS.map((r) => change(r.split(',')).join(','));
const add = async () => {
  const upload = await send(s, who, 'clients.csv', csv());
  const tables = everything(await looked(s, who, upload));
  const { id } = await s.sources.add(who, { upload, name: 'Clients', tables });
  return settled(s, who, id);
};
const replace = async (id: string, bytes: Buffer) => {
  const upload = await send(s, who, 'clients.csv', bytes);
  await looked(s, who, upload);
  await s.sources.replace(who, { id, upload });
  return settled(s, who, id);
};
type Page = Awaited<ReturnType<typeof settled>>;
const settle = async (page: Page, more: Partial<Decision> = {}) => {
  await s.sources.settle(who, answer(page, more));
  return settled(s, who, page.id);
};
/** The copy that is in use, as it is kept. */
const last = async (id: string) => {
  const copies = await s.t.db.withTenant(who, (tx) =>
    tx.select().from(schema.snapshots).where(eq(schema.snapshots.sourceId, id)),
  );
  const [[table, kept] = []] = Object.entries(copies.sort((a, b) => b.number - a.number)[0]?.tables ?? {});
  if (!table || !kept) throw new Error('There is no copy');
  return { table, ...kept };
};
const contents = async (id: string) => (await last(id)).fingerprint;
const record = async (id: string, value: string) => {
  const { table, at } = await last(id);
  const text = await s.store.readAll(who, { kind: 'manifest', snapshot: at, table });
  return s.copies.rows(who, JSON.parse(text.toString()), value);
};
const names = (page: Page) => page.tables[0]?.columns.map((c) => c.name);

describe('a file whose columns changed', () => {
  it('is told to the systems that asked, once', async () => {
    const { id } = await add();
    const { orgId, workspaceId } = who;
    const webhook = newId('webhook');
    await s.t.db.withTenant(who, async (tx) => {
      const secret = await s.parts.vault.seal(tx, who, 'webhook.secret', 'whsec_x');
      await tx.insert(schema.webhooks).values({
        ...{ id: webhook, orgId, workspaceId, person: who.actor.id, secret },
        ...{ url: 'https://hooks.harbour.example/', events: ['source.drift'] },
      });
    });
    await makeMember(s.t, orgId, 'analyst', who.actor.id);
    await replace(id, csv());
    await replace(id, csv('client_id,name,licences,joined'));
    const calls = await s.t.db.withTenant(who, (tx) => tx.select().from(schema.webhookCalls));
    expect(calls.map((c) => JSON.parse(c.body ?? '').data)).toEqual([{ source_id: id, source: 'Clients' }]);
    // And so are the people who can settle it, until somebody has
    const told = () => new Notifications(s.t).list(who, 'analyst');
    expect(await told()).toMatchObject({ unread: 1, notes: [{ kind: 'source.changed', about: 'Clients' }] });
    const [note] = (await told()).notes;
    await new Notifications(s.t).read(who, [note?.id ?? '']);
    // Another file with the same fault is not news
    const again = await replace(id, csv('client_id,name,licences,joined'));
    expect(await told()).toMatchObject({ unread: 0, notes: [{ id: note?.id }] });
    await settle(again);
  });
  it('is settled in one step when a column got another name, and nothing is written again', async () => {
    const { id } = await add();
    const before = await contents(id);
    const stopped = await replace(id, csv('client_id,name,licences,joined'));
    expect(stopped).toMatchObject({ status: 'changed', copy: 1, copies: [{ number: 1 }] });
    // The last good copy stays in use
    expect(names(stopped)).toEqual(['client_id', 'name', 'seats', 'joined']);
    expect(await record(id, 'C-3')).toMatchObject([{ seats: 21 }]);
    const [table] = stopped.change?.tables ?? [];
    expect(table).toMatchObject({
      label: 'clients',
      compared: 40,
      missing: [{ name: 'seats', type: 'number', match: { name: 'licences', share: 100 } }],
      retyped: [],
      added: [{ name: 'licences', type: 'number', examples: ['0', '7', '14'] }],
    });

    const done = await settle(stopped);
    expect(done).toMatchObject({
      status: 'ok',
      problem: null,
      change: null,
      copy: 2,
      copies: [{ shape: 2 }, { shape: 1 }],
    });
    expect(done.shapes[0]?.change).toBe('“seats” is now called “licences”');
    // It keeps its name here, so whatever was built on it goes on, and the rows are the same ones
    expect(names(done)).toEqual(['client_id', 'name', 'seats', 'joined']);
    expect(await contents(id)).toBe(before);
    expect((await trail(s, who)).join()).toContain('Changed columns settled in 1 table');
    // Later files are read the same way, and one with the old name is a change once more
    expect(await replace(id, csv('client_id,name,licences,joined'))).toMatchObject({ status: 'ok', copy: 2 });
    const back = await settle(await replace(id, csv()));
    expect(back).toMatchObject({ status: 'ok', copy: 3 });
    expect(await contents(id)).toBe(before);
  });

  it('lets a person say that it is another column', async () => {
    const { id } = await add();
    const stopped = await replace(id, csv('client_id,name,licences,joined'));
    const done = await settle(stopped, { missing: [{ name: 'seats', now: null }], add: ['licences'] });
    expect(done).toMatchObject({ status: 'ok', copy: 2 });
    expect(names(done)).toEqual(['client_id', 'name', 'joined', 'licences']);
    expect(done.shapes[0]?.change).toBe('“seats” has gone. “licences” added');
    // The old one comes back later. It is new again, and only noted
    const both = await replace(
      id,
      csv(
        `${HEAD},licences`,
        ROWS.map((r) => `${r},5`),
      ),
    );
    expect(both).toMatchObject({ status: 'ok', tables: [{ added: [{ name: 'seats', type: 'number' }] }] });
  });

  it('gives a new column another name here when an old one still has it', async () => {
    const { id } = await add();
    await settle(await replace(id, csv('client_id,name,licences,joined')));
    // Now `seats` is something else entirely
    const rows = ROWS.map((r) => `${r},Desk of ${r.split(',')[0]}`);
    const noted = await replace(id, csv('client_id,name,licences,joined,seats', rows));
    expect(noted.tables[0]?.added.map((a) => a.name)).toEqual(['seats']);
    await s.sources.include(who, { id, table: noted.tables[0]?.id ?? '', columns: ['seats'] });
    const done = await replace(id, csv('client_id,name,licences,joined,seats', rows));
    expect(names(done)).toEqual(['client_id', 'name', 'seats', 'joined', 'seats_2']);
    expect(await record(id, 'C-3')).toMatchObject([{ seats: 21, seats_2: 'Desk of C-3' }]);
  });

  it('stops when a column holds something else, and reads it as somebody says', async () => {
    const { id } = await add();
    const words = csv(
      HEAD,
      cells(([a = '', b = '', c, d = '']) => [a, b, Number(c) % 2 ? 'many' : 'few', d]),
    );
    const stopped = await replace(id, words);
    expect(stopped).toMatchObject({
      status: 'changed',
      problem: { title: 'A column holds something else in “clients”' },
      change: { tables: [{ missing: [], retyped: [{ name: 'seats', type: 'number', share: 100 }] }] },
    });
    // As before: blank wherever it does not fit, and nobody is asked about that again
    const blank = await settle(stopped, { retyped: [{ name: 'seats', read: 'as-before' }] });
    expect(blank).toMatchObject({ status: 'ok', copy: 2, shapes: [{ number: 1 }] });
    expect(blank.tables[0]?.columns[2]).toMatchObject({ name: 'seats', type: 'number', blank: 40, misfits: 40 });
    expect(await replace(id, words)).toMatchObject({ status: 'ok', copy: 2 });

    const second = await add_('Second');
    const now = await settle(await replace(second.id, words));
    expect(now.tables[0]?.columns[2]).toMatchObject({ name: 'seats', type: 'category', misfits: 0 });
    expect(now.shapes[0]?.change).toBe('“seats” holds something else');
  });
  const add_ = async (name: string) => {
    const upload = await send(s, who, 'clients.csv', csv(), 2);
    const tables = everything(await looked(s, who, upload));
    return settled(s, who, (await s.sources.add(who, { upload, name, tables })).id);
  };

  it('notices dates that are written the other way round, and not a few mistakes', async () => {
    const { id } = await add();
    const few = cells(([a = '', b = '', c = '', d = '']) => [a, b, /^C-[3-8]$/.test(a) ? 'many' : c, d]);
    expect(await replace(id, csv(HEAD, few))).toMatchObject({
      status: 'ok',
      copy: 2,
      tables: [{ columns: [{}, {}, { misfits: 6 }, {}] }],
    });
    const american = cells(([a = '', b = '', c = '', d = '']) => [a, b, c, d.replace(/^(\d+)\/(\d+)/, '$2/$1')]);
    const stopped = await replace(id, csv(HEAD, american));
    expect(stopped.change?.tables[0]?.retyped).toMatchObject([
      { name: 'joined', type: 'date', now: { type: 'date', writing: { day_first: false } } },
    ]);
    await settle(stopped);
    expect(await record(id, 'C-20')).toMatchObject([{ joined: '2025-03-21' }]);
  });

  it('takes only a whole answer, once, from somebody who may give it', async () => {
    const { id } = await add();
    const stopped = await replace(id, csv('client_id,company,licences,joined'));
    const ask = (more: Partial<Decision>, change = {}) =>
      fault(s.sources.settle(who, { ...answer(stopped, more), ...change }));
    expect(await ask({ missing: [{ name: 'seats', now: 'licences' }] })).toContain('every column of “clients”');
    const both = (now: string) => ['name', 'seats'].map((name) => ({ name, now }));
    expect(await ask({ missing: both('company') })).toContain('cannot both be the same');
    expect(await ask({ missing: both('company'), add: ['company'] })).toContain('cannot both be the same');
    expect(await ask({ add: ['nothing'] })).toContain('every column of “clients”');
    expect(await ask({}, { tables: [] })).toContain('every table');
    expect(await ask({}, { change: 'job_other' })).toContain('settled this already');
    expect(await fault(s.sources.settle(await somebody(s.t.db), answer(stopped)))).toContain('nothing at this address');
    expect(await settled(s, who, id)).toMatchObject({ status: 'changed' });
    const twice = await Promise.all([1, 2].map(() => fault(s.sources.settle(who, answer(stopped)))));
    expect(twice.filter(Boolean)).toEqual([expect.stringContaining('settled this already')]);
    expect(await settled(s, who, id)).toMatchObject({ status: 'ok', copy: 2 });
  });

  it('has no schedule', async () => {
    const { id, every, dueAt } = await add();
    expect([every, dueAt]).toEqual(['hand', null]);
    expect(await fault(s.sources.schedule(who, { id, every: 'day' }))).toContain('nothing at this address');
  });

  it('keeps the answer when the file itself is no longer there', async () => {
    const { id } = await add();
    const stopped = await replace(id, csv('client_id,name,licences,joined'));
    await s.t.asAdmin((admin) => admin`update churngrid.uploads set expires_at = now()`);
    expect(await settle(stopped)).toMatchObject({ status: 'failed', problem: { title: 'The change is settled' } });
    expect(await replace(id, csv('client_id,name,licences,joined'))).toMatchObject({ status: 'ok', copy: 2 });
  });

  it('finds another column to split by when the one it had is gone', async () => {
    const { id } = await add();
    const rows = cells(([, ...rest]) => rest).map((r, i) => `${r},R-${i}`);
    const stopped = await replace(id, csv('name,seats,joined,ref', rows));
    // Every value of the two is different, so this is not a new name
    expect(stopped.change?.tables[0]?.missing).toEqual([{ name: 'client_id', type: 'id', match: null }]);
    const done = await settle(stopped, { add: ['ref'] });
    expect(done).toMatchObject({ status: 'ok', tables: [{ key: 'ref' }] });
    expect(await record(id, 'R-3')).toMatchObject([{ seats: 21 }]);
    // Nothing of what was found stays behind, because it quotes rows
    const looks = await s.store.readAll(who, { kind: 'look', of: id, number: 1 }).catch((e) => e.name);
    expect(looks).toBe('NoSuchFile');
  });
});
