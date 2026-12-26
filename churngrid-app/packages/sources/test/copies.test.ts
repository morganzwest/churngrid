/** Copies made by the real reader, kept in real storage, and read one record at a time. */
import { randomBytes } from 'node:crypto';
import { type ColumnPlan, CopyResult, type FilePass, LookResult, MOST_PARTS, newId } from '@churngrid/contract';
import type { Tenant } from '@churngrid/db';
import { Inside } from '@churngrid/egress';
import { connectStorage, prepareBuckets, Store } from '@churngrid/storage';
import { makeTenant, startDatabase, startObjects, startReader, type TestDatabase } from '@churngrid/testing';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { LocalKey, Vault } from '@churngrid/vault';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Copies, type Place, partOf } from '../src/index.ts';

const keys = makeTokenKeys();
let t: TestDatabase;
let objects: Awaited<ReturnType<typeof startObjects>>;
let reader: Awaited<ReturnType<typeof startReader>>;
let store: Store;
let harbour: Required<Tenant>;
let tidewell: Required<Tenant>;
beforeAll(async () => {
  [t, objects, reader] = await Promise.all([startDatabase(), startObjects(), startReader(keys.publicKey)]);
  const s3 = connectStorage(objects.connection);
  await prepareBuckets(s3, { files: 'files', anchors: 'anchors' });
  store = new Store({ s3, bucket: 'files', vault: new Vault(new LocalKey(randomBytes(32))), db: t.db });
  harbour = await makeTenant(t.db, 'Harbour IT Support');
  tidewell = await makeTenant(t.db, 'Tidewell Payroll');
});
afterAll(() => Promise.all([t?.stop(), objects?.stop(), reader?.stop()]));

const ask = async (tenant: Required<Tenant>, input: object) => {
  const token = new TokenMaker(keys.privateKey).job(
    { for: 'reader', job: newId('job'), org: tenant.orgId, workspace: tenant.workspaceId, kind: 'read' },
    300,
  );
  const event = await new Inside(reader.address).job(token, input);
  if (event.type !== 'done') throw new Error(event.problem);
  return event.result;
};
const upload = async (tenant: Required<Tenant>, text: string): Promise<FilePass> => {
  const item = { kind: 'upload', upload: newId('upload') } as const;
  await store.write(tenant, item, Buffer.from(text));
  return store.pass(tenant, item);
};
const column = (name: string, type: ColumnPlan['type'], writing: ColumnPlan['writing'] = {}): ColumnPlan => ({
  name,
  type,
  writing,
  keep: true,
});

/** One copy of a table, as the app will make it. */
async function copy(tenant: Required<Tenant>, text: string, columns: ColumnPlan[], key: string, before?: Place) {
  const snapshot = newId('snapshot');
  const table = before?.table ?? newId('table');
  const items = Array.from({ length: MOST_PARTS }, (_, part) => ({ kind: 'snapshot', snapshot, table, part }) as const);
  const { copied } = CopyResult.parse(
    await ask(tenant, {
      do: 'copy',
      file: await upload(tenant, text),
      choices: {},
      table: null,
      plan: { columns, key, last: before?.fingerprints ?? [], parts: await store.passesToWrite(tenant, items) },
    }),
  );
  if (!copied) throw new Error('Nothing was copied');
  const parts = copied.parts.map(({ size }, i) => (size === null ? before?.parts[i] : { snapshot }));
  return {
    copied,
    snapshot,
    place: { table, key, parts, fingerprints: copied.parts.map((p) => p.fingerprint) } as Place & {
      fingerprints: string[];
    },
  };
}
declare module '../src/index.ts' {
  interface Place {
    fingerprints?: string[];
  }
}

const COLUMNS = [
  column('ticket_id', 'id'),
  column('client', 'category'),
  column('opened_on', 'date', { day_first: true }),
  column('hours', 'number'),
  column('urgent', 'yes_no'),
];
const tickets = (count: number, clients: number) =>
  Array.from(
    { length: count },
    (_, i) => `T-${i},Client ${(i * 7919) % clients},${1 + (i % 28)}/03/2025,${i % 9}.5,yes`,
  );
const text = (rows: string[]) => `${COLUMNS.map((c) => c.name).join(',')}\n${rows.join('\n')}\n`;

describe('a copy', () => {
  it('starts with a look at what the file holds', async () => {
    const { found } = LookResult.parse(
      await ask(harbour, { do: 'look', file: await upload(harbour, text(tickets(500, 20))), choices: {} }),
    );
    expect(found?.tables[0]?.columns.map((c) => c.type)).toEqual(['id', 'category', 'date', 'number', 'yes_no']);
  });

  it('gives back one record with the right types, and nothing about the others', async () => {
    const { place } = await copy(harbour, text([...tickets(300, 30), 'T-x,Zoë & Łódź Ltd,,,']), COLUMNS, 'client');
    const copies = new Copies(store);
    const rows = await copies.rows(harbour, place, ' Client 7 ');
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((r) => r.client))).toEqual(new Set(['Client 7']));
    const first = rows.find((r) => r.ticket_id === 'T-' + rows[0]?.ticket_id?.toString().slice(2));
    expect(first).toMatchObject({ opened_on: expect.stringMatching(/^2025-03-\d\d$/), urgent: true });
    expect(await copies.rows(harbour, place, 'Zoë & Łódź Ltd')).toEqual([
      { ticket_id: 'T-x', client: 'Zoë & Łódź Ltd', opened_on: null, hours: null, urgent: null },
    ]);
    expect(await copies.rows(harbour, place, 'Client 7', { columns: ['hours'], most: 3 })).toHaveLength(3);
    expect(Object.keys((await copies.rows(harbour, place, 'Client 7', { columns: ['hours'] }))[0] ?? {})).toEqual([
      'client',
      'hours',
    ]);
    for (const nobody of ['Client 999', '', 'client 7']) expect(await copies.rows(harbour, place, nobody)).toEqual([]);
  });

  it('shares the parts that did not change', async () => {
    const rows = tickets(120_000, 4000);
    const first = await copy(harbour, text(rows), COLUMNS, 'client');
    expect(first.copied.parts).toHaveLength(4);
    const second = await copy(harbour, text([...rows, 'T-new,Client 5,1/4/2025,1,no']), COLUMNS, 'client', first.place);
    const changed = partOf('Client 5', 4);
    expect(second.copied.parts.map((p) => p.size !== null)).toEqual([0, 1, 2, 3].map((i) => i === changed));
    const copies = new Copies(store);
    // The old copy is as it was, and the new one is whole
    expect(await copies.rows(harbour, first.place, 'Client 5')).toHaveLength(30);
    expect(await copies.rows(harbour, second.place, 'Client 5')).toHaveLength(31);
    const elsewhere = Array.from({ length: 50 }, (_, i) => `Client ${i}`).find((c) => partOf(c, 4) !== changed) ?? '';
    expect(await copies.rows(harbour, second.place, elsewhere)).toHaveLength(30);
  });

  it("cannot be read as another organisation's", async () => {
    const { place } = await copy(harbour, text(tickets(10, 2)), COLUMNS, 'client');
    const copies = new Copies(store);
    expect(await copies.rows(harbour, place, 'Client 1')).toHaveLength(5);
    await expect(copies.rows(tidewell, place, 'Client 1')).rejects.toThrow();
  });

  /** A table of 20 million rows has 256 parts of about 78,000. A record is only ever looked for in one of them. */
  it('finds one record in a full-sized part in under 50 ms once warm', async () => {
    const count = 78_000;
    const { place, copied } = await copy(harbour, text(tickets(count, 300)), COLUMNS, 'client');
    expect(copied.parts).toHaveLength(2);
    const copies = new Copies(store);
    await copies.rows(harbour, place, 'Client 1');
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const at = performance.now();
      expect(await copies.rows(harbour, place, 'Client 1')).toHaveLength(count / 300);
      times.push(performance.now() - at);
    }
    expect(times.sort((a, b) => a - b)[10]).toBeLessThan(50);
  });
});
