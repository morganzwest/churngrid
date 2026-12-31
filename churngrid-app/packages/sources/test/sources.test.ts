/** From a file on somebody's computer to a source with dated copies, with everything real in between. */
import { randomBytes } from 'node:crypto';
import { newId } from '@churngrid/contract';
import { eq, schema } from '@churngrid/db';
import { Busy } from '@churngrid/egress';
import type { Worker } from '@churngrid/queue';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PIECE, tidy } from '../src/index.ts';
import {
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
  s.log.length = 0;
});
afterEach(() => expect(s.log.filter((e) => e.event === 'poll-failed')).toEqual([]));

const CLIENTS =
  'client_id,client_name,email,seats,active\nC-1,Aldermere Dental,a@aldermere.example,12,yes\nC-2,Brightwick Legal,b@brightwick.example,,no\nC-3,Corrin Vets,c@corrin.example,7,yes\n';
const add = async (text = CLIENTS, name = 'Clients', file = 'clients.csv') => {
  const upload = await send(s, who, file, Buffer.from(text));
  const tables = everything(await looked(s, who, upload));
  return { upload, ...(await s.sources.add(who, { upload, name, tables })) };
};
const replace = async (id: string, text: string, file = 'clients.csv') =>
  s.sources.replace(who, {
    id,
    upload: await looked(s, who, await send(s, who, file, Buffer.from(text))).then((u) => u.id),
  });

describe('an upload', () => {
  it('carries on where a lost connection stopped, and arrives whole', async () => {
    const head = 'client_id,note\n';
    const rows = Array.from({ length: 180_000 }, (_, i) => `C-${i},${'x'.repeat(90)}\n`).join('');
    const bytes = Buffer.from(head + rows);
    expect(bytes.length).toBeGreaterThan(PIECE * 2);
    const file = { name: 'big.csv', size: bytes.length, modified: 7 };
    const piece = (n: number) => bytes.subarray(n * PIECE, (n + 1) * PIECE);
    const { id, have } = await s.uploads.start(who, file);
    expect(have).toEqual([]);
    // The last one first, and one of them twice, as happens when an answer is lost
    await s.uploads.piece(who, id, 2, piece(2));
    await Promise.all([s.uploads.piece(who, id, 0, piece(0)), s.uploads.piece(who, id, 0, piece(0))]);
    expect(await fault(s.uploads.finish(who, id))).toBe('Some of the file has not arrived yet.');

    expect(await s.uploads.start(who, file)).toEqual({ id, piece: PIECE, have: [0, 2] });
    // Another file, or the same one changed since, starts from nothing
    expect((await s.uploads.start(who, { ...file, modified: 8 })).have).toEqual([]);
    const other: Workspace = { ...who, actor: { ...who.actor, id: newId('user') } };
    expect((await s.uploads.start(other, file)).id).not.toBe(id);
    expect(await fault(s.uploads.piece(other, id, 1, piece(1)))).toBe('There is nothing at this address.');

    await s.uploads.piece(who, id, 1, piece(1));
    await Promise.all([s.uploads.finish(who, id), s.uploads.finish(who, id)]);
    const { status, found } = await looked(s, who, id);
    expect(status).toBe('ready');
    expect(found?.tables[0]).toMatchObject({ rows: 180_000, columns: [{ name: 'client_id', type: 'id' }, {}] });
    expect((await s.store.readAll(who, { kind: 'upload', upload: id })).equals(bytes)).toBe(true);
    const looks = await s.t.db.withTenant(who, (tx) => tx.select().from(schema.jobs));
    expect(looks).toHaveLength(1);
  });

  it('never takes a second, different piece in the same place', async () => {
    const [one, two] = [randomBytes(500), randomBytes(500)];
    const { id } = await s.uploads.start(who, { name: 'a.csv', size: 500, modified: 1 });
    await s.uploads.piece(who, id, 0, one);
    const changed = 'This file was changed while it was being sent. Save it, then choose it again.';
    expect(await fault(s.uploads.piece(who, id, 0, two))).toBe(changed);
    for (const [number, bytes] of [
      [1, one],
      [0, one.subarray(1)],
      [0, Buffer.alloc(0)],
    ] as const)
      expect(await fault(s.uploads.piece(who, id, number, bytes))).toBe(changed);
  });

  it('is refused before it is sent when it can never be read', async () => {
    const begin = (size: number) => fault(s.uploads.start(who, { name: 'a.csv', size, modified: 1 }));
    expect(await begin(0)).toBe('This file is empty.');
    expect(await begin(5 * 1024 ** 3 + 1)).toContain('larger than 5 GB');
    expect(await begin(5 * 1024 ** 3)).toBeUndefined();
    for (let i = 0; i < 19; i++) await s.uploads.start(who, { name: `${i}.csv`, size: 5, modified: 1 });
    expect(await fault(s.uploads.start(who, { name: 'one more.csv', size: 5, modified: 1 }))).toContain(
      'Too many files',
    );
  });

  it('says in plain words why it could not be read, and takes a correction', async () => {
    const bad = await send(s, who, 'export.csv', Buffer.from('client_id,name\nC-1,"Aldermere\nC-2,Brightwick\n'));
    const refused = await looked(s, who, bad);
    expect(refused).toMatchObject({ status: 'refused', found: null });
    expect(refused.problem?.title).toBeTruthy();
    expect(await trail(s, who)).toEqual([`File refused: ${refused.problem?.title}`]);
    expect(await fault(s.sources.add(who, { upload: bad, name: 'x', tables: [] }))).toContain('cannot be used');

    const id = await send(s, who, 'odd.csv', Buffer.from('a;b,c\n1;2,3\n4;5,6\n7;8,9\n'));
    const first = (await looked(s, who, id)).found;
    const separator = first?.separator === ',' ? ';' : ',';
    await s.uploads.again(who, id, { separator });
    const second = await looked(s, who, id);
    expect(second.choices).toEqual({ separator });
    expect(second.found?.separator).toBe(separator);
  });

  it('leaves nothing behind when it is dropped or a day old', async () => {
    const [dropped, half, old] = [
      await send(s, who, 'a.csv', Buffer.from(CLIENTS)),
      (await s.uploads.start(who, { name: 'b.csv', size: PIECE + 1, modified: 1 })).id,
      await send(s, who, 'c.csv', Buffer.from(CLIENTS)),
    ];
    await looked(s, who, dropped);
    await looked(s, who, old);
    await s.uploads.piece(who, half, 0, Buffer.alloc(PIECE));
    await s.uploads.drop(who, dropped);
    expect(await fault(s.uploads.state(who, dropped))).toBe('There is nothing at this address.');
    await tidy(s.parts, new AbortController().signal);
    expect(await s.t.db.withTenant(who, (tx) => tx.select().from(schema.uploads))).toHaveLength(2);
    await s.t.asAdmin((admin) => admin`update churngrid.uploads set expires_at = now() where id in (${half}, ${old})`);
    expect(await fault(s.uploads.state(who, old))).toBe('There is nothing at this address.');
    await tidy(s.parts, new AbortController().signal);
    expect(await s.t.db.withTenant(who, (tx) => tx.select().from(schema.uploads))).toEqual([]);
    expect(await s.store.removeWorkspace(who)).toBe(0);
  });
});

describe('a source', () => {
  it('has its first copy, with contact details left out', async () => {
    const { id, upload } = await add();
    const page = await settled(s, who, id);
    expect(page).toMatchObject({
      name: 'Clients',
      detail: 'clients.csv',
      status: 'ok',
      rows: 3,
      copy: 1,
      problem: null,
    });
    const [table] = page.tables;
    expect(table).toMatchObject({ label: 'clients', key: 'client_id', rows: 3, leftOut: ['email'] });
    expect(table?.columns.map((c) => [c.name, c.type, c.blank, c.distinct])).toEqual([
      ['client_id', 'id', 0, 3],
      ['client_name', expect.any(String), 0, 3],
      ['seats', 'number', 1, 2],
      ['active', 'yes_no', 0, 2],
    ]);
    expect(table?.columns[2]?.examples.sort()).toEqual(['12', '7']);
    expect(table?.columns[3]?.examples.sort()).toEqual(['No', 'Yes']);
    expect(page.copies).toMatchObject([
      { number: 1, rows: 3, shape: 1, fingerprint: expect.stringMatching(/^\w{64}$/) },
    ]);
    expect(page.shapes).toMatchObject([{ number: 1, change: 'First shape: 1 table, 4 columns', person: who.actor.id }]);
    expect(await trail(s, who)).toEqual(['Copy v1 made, 3 rows', 'Source added, 1 table']);
    expect((await s.sources.list(who)).sources).toMatchObject([{ id, tables: ['clients'], rows: 3, status: 'ok' }]);
    // The upload goes at the next tidying, and the copy stays
    await tidy(s.parts, new AbortController().signal);
    await expect(s.store.readAll(who, { kind: 'upload', upload })).rejects.toThrow();
    expect((await s.sources.one(who, id)).tables[0]?.columns[0]?.examples).toHaveLength(3);
  });

  it('takes only tables and columns that are in the file, and a name of its own', async () => {
    await add();
    const upload = await send(s, who, 'clients.csv', Buffer.from(CLIENTS), 2);
    const [table] = everything(await looked(s, who, upload));
    if (!table) throw new Error('No table');
    const attempt = (tables: (typeof table)[], name = 'More') => fault(s.sources.add(who, { upload, name, tables }));
    expect(await attempt([])).toBe('Choose at least one table.');
    expect(await attempt([{ ...table, name: 'other' }])).toContain('not the tables that were found');
    expect(await attempt([table, table])).toContain('not the tables that were found');
    expect(await attempt([{ ...table, columns: table.columns.slice(1) }])).toContain('not the tables that were found');
    expect(await attempt([{ ...table, columns: table.columns.map((c) => ({ ...c, keep: false })) }])).toContain(
      'Keep at least one column',
    );
    expect(await attempt([table], ' ')).toBe('Enter a name.');
    expect(await attempt([table], 'CLIENTS')).toBe('Another source already has this name.');
    expect(await attempt([table])).toBeUndefined();
    expect(await attempt([table], 'Again')).toContain('cannot be used');
  });

  it('makes a second copy only when something changed, and keeps the first', async () => {
    const { id } = await add();
    const first = await settled(s, who, id);
    // The same rows in another order
    const [head, ...rows] = CLIENTS.trimEnd().split('\n');
    await replace(id, [head, ...rows.reverse()].join('\n'), 'clients-june.csv');
    const same = await settled(s, who, id);
    expect(same).toMatchObject({ copy: 1, detail: 'clients-june.csv', status: 'ok' });
    expect(same.copies).toEqual(first.copies);
    expect((await trail(s, who))[0]).toBe('Synced. Nothing had changed');

    await replace(id, `${CLIENTS}C-4,Dunmore Print,d@dunmore.example,3,yes\n`);
    const second = await settled(s, who, id);
    expect(second.copies.map((c) => [c.number, c.rows])).toEqual([
      [2, 4],
      [1, 3],
    ]);
    expect(second.copies[1]).toEqual(first.copies[0]);
  });

  it('keeps the last good copy when a column has gone or the file is broken', async () => {
    const { id } = await add();
    await settled(s, who, id);
    await replace(id, CLIENTS.replace('seats', 'licences'));
    const changed = await settled(s, who, id);
    expect(changed).toMatchObject({ status: 'changed', copy: 1, rows: 3 });
    expect(changed.problem).toEqual({
      title: 'A column has gone from “clients”',
      text: '“seats” was there before. The last good copy is still in use.',
    });
    expect(changed.tables[0]?.columns[0]?.examples).toHaveLength(3);
    // A new column alone changes nothing
    await replace(id, CLIENTS.replace(/$/gm, (_, at) => (at === 0 ? '' : ',x')).replace('active,x', 'active,extra'));
    expect((await settled(s, who, id)).status).toBe('ok');
    const bad = await send(s, who, 'bad.csv', Buffer.from('client_id,name\nC-1,"Alder\n'), 9);
    expect((await looked(s, who, bad)).status).toBe('refused');
    expect(await fault(s.sources.replace(who, { id, upload: bad }))).toContain('cannot be used');
  });

  it('gives up after four tries when the reader fails, and says so', async () => {
    const upload = await send(s, who, 'clients.csv', Buffer.from(CLIENTS));
    const tables = everything(await looked(s, who, upload));
    const { job } = s.parts.reader;
    let asked = 0;
    s.parts.reader.job = async () => {
      asked++;
      // No place at first, which is not a try
      if (asked <= 3) throw new Busy('Every place is taken');
      return { type: 'failed', problem: 'Something went wrong', again: true };
    };
    try {
      const { id } = await s.sources.add(who, { upload, name: 'Clients', tables });
      const page = await settled(s, who, id);
      expect(asked).toBe(3 + 4);
      expect(page).toMatchObject({ status: 'failed', copy: null, rows: null });
      expect(page.problem?.title).toBe('The last copy was not finished');
      expect((await trail(s, who))[0]).toBe('Copying failed');
    } finally {
      s.parts.reader.job = job;
    }
  });

  it('stops its copy when it is removed in the middle', async () => {
    const upload = await send(s, who, 'clients.csv', Buffer.from(CLIENTS));
    const tables = everything(await looked(s, who, upload));
    const { job } = s.parts.reader;
    let [asked, stopped] = [false, false];
    s.parts.reader.job = (_token, _input, { signal } = {}) =>
      new Promise((_, no) => {
        asked = true;
        signal?.addEventListener('abort', () => {
          stopped = true;
          no(new Error('stopped'));
        });
      });
    try {
      const { id } = await s.sources.add(who, { upload, name: 'Clients', tables });
      await expect.poll(() => asked, { timeout: 10_000 }).toBe(true);
      // What another system sent about its records goes with it, or nobody would find it any more
      const sent = () => s.t.db.withTenant(who, (tx) => tx.select().from(schema.recordChanges));
      await s.t.asAdmin(
        (
          admin,
        ) => admin`insert into churngrid.record_changes (org_id, workspace_id, table_id, record_id, key, given, times)
          select org_id, workspace_id, id, 'C-1', 'client_id', '{"client_id": "C-1"}', '{}'
            from churngrid.source_tables where source_id = ${id}`,
      );
      expect(await sent()).toHaveLength(1);
      await s.sources.remove(who, id);
      expect(await sent()).toEqual([]);
      await expect.poll(() => stopped, { timeout: 20_000 }).toBe(true);
      // Nobody hears about a failure that they asked for
      expect((await trail(s, who))[0]).toBe('Source removed. Its copies are deleted in 30 days');
    } finally {
      s.parts.reader.job = job;
    }
  });

  it('is copied by one job at a time', async () => {
    await worker.stop();
    try {
      const upload = async (n: number) => {
        const id = await send(s, who, `${n}.csv`, Buffer.from(CLIENTS), n);
        const [one] = [s.work()];
        await looked(s, who, id);
        await one?.stop();
        return id;
      };
      const [a, b] = [await upload(1), await upload(2)];
      const { id } = await s.sources.add(who, {
        upload: a,
        name: 'Clients',
        tables: everything(await looked(s, who, a)),
      });
      expect(await fault(s.sources.replace(who, { id, upload: b }))).toContain('is being copied');
      // Refused, so the second file is still there to be used
      expect((await s.uploads.state(who, b)).status).toBe('ready');
    } finally {
      worker = s.work();
    }
  });

  it('is renamed and removed, and its copies go after 30 days', async () => {
    const { id } = await add();
    const tickets = await add('ref,hours\nT-1,2\n', 'Tickets', 'tickets.csv');
    await settled(s, who, id);
    // Otherwise its copy may be the newest thing in the audit trail
    await settled(s, who, tickets.id);
    expect(await fault(s.sources.rename(who, { id, name: 'tickets' }))).toBe('Another source already has this name.');
    await s.sources.rename(who, { id, name: 'Our clients' });
    expect((await s.sources.one(who, id)).name).toBe('Our clients');
    const [copy] = (await s.sources.one(who, id)).copies;
    const files = () => s.store.readAll(who, { kind: 'manifest', snapshot: copy?.id ?? '', table: tableId });
    const tableId = (await s.sources.one(who, id)).tables[0]?.id ?? '';
    await s.sources.remove(who, id);
    expect(await fault(s.sources.one(who, id))).toBe('There is nothing at this address.');
    expect((await s.sources.list(who)).sources.map((x) => x.name)).toEqual(['Tickets']);
    await tidy(s.parts, new AbortController().signal);
    expect(await files()).toBeTruthy();
    await s.t.asAdmin((a) => a`update churngrid.sources set removed_at = now() - interval '31 days' where id = ${id}`);
    await tidy(s.parts, new AbortController().signal);
    await expect(files()).rejects.toThrow();
    expect((await trail(s, who))[0]).toBe('1 copy deleted, 30 days after the source was removed');
    await tidy(s.parts, new AbortController().signal);
    expect((await trail(s, who)).filter((e) => e.includes('30 days after'))).toHaveLength(1);
  });

  it('belongs to one workspace', async () => {
    const { id } = await add();
    await settled(s, who, id);
    const other = await somebody(s.t.db);
    expect((await s.sources.list(other)).sources).toEqual([]);
    for (const work of [
      () => s.sources.one(other, id),
      () => s.sources.rename(other, { id, name: 'Mine' }),
      () => s.sources.remove(other, id),
    ])
      expect(await fault(work())).toBe('There is nothing at this address.');
  });

  it('has copies and shapes that the application cannot change or delete', async () => {
    const { id } = await add();
    await settled(s, who, id);
    const { snapshots, schemaVersions } = schema;
    for (const table of [snapshots, schemaVersions]) {
      const mine = eq(table.sourceId, id);
      for (const work of [
        () => s.t.db.withTenant(who, (tx) => tx.delete(table).where(mine)),
        () => s.t.db.withTenant(who, (tx) => tx.update(table).set({ number: 9 }).where(mine)),
      ])
        await expect(work()).rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });
});
