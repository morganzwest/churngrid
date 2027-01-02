import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { newId } from '@churngrid/contract';
import type { Tenant } from '@churngrid/db';
import { anchorAll, append, compareWithAnchors } from '@churngrid/ledger';
import { makeTenant, startDatabase, startObjects, startTogether, type TestDatabase } from '@churngrid/testing';
import { LocalKey, Vault } from '@churngrid/vault';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decrypt, encrypt, encryptPart, type FileKey, HEADER, PIECE } from '../src/format.ts';
import { connectStorage, type Item, LockedAnchors, prepareBuckets, Store } from '../src/index.ts';
import { pathOf } from '../src/path.ts';

const file = (key = randomBytes(32)): FileKey => ({ version: 1, salt: randomBytes(32), key });
async function* of(...chunks: Uint8Array[]) {
  yield* chunks;
}
const gather = async (source: AsyncIterable<Uint8Array>) => {
  const parts: Uint8Array[] = [];
  for await (const part of source) parts.push(part);
  return Buffer.concat(parts);
};
const open = (bytes: Buffer, key: Uint8Array) => gather(decrypt(of(bytes.subarray(HEADER)), key));

describe('the file format', () => {
  it.each([0, 1, PIECE - 1, PIECE, PIECE + 1, PIECE * 3, PIECE * 3 + 77])('gives back %i bytes', async (size) => {
    const bytes = randomBytes(size);
    const f = file();
    const chunks = [bytes.subarray(0, size / 3), bytes.subarray(size / 3, size / 2), bytes.subarray(size / 2)];
    const locked = await gather(encrypt(of(...chunks), f));
    expect(locked.length).toBe(HEADER + size + 16 * Math.max(1, Math.ceil(size / PIECE)));
    expect((await open(locked, f.key)).equals(bytes)).toBe(true);
  });
  it('notices every way a file can be altered', async () => {
    const f = file();
    const locked = await gather(encrypt(of(randomBytes(PIECE * 3)), f));
    const step = PIECE + 16;
    const piece = (i: number) => locked.subarray(HEADER + i * step, HEADER + (i + 1) * step);
    const start = locked.subarray(0, HEADER);
    const flipped = Buffer.from(locked);
    flipped[HEADER + 10] = (flipped[HEADER + 10] ?? 0) ^ 1;
    const altered = {
      'one bit': flipped,
      'last piece gone': Buffer.concat([start, piece(0), piece(1)]),
      'cut in the middle': locked.subarray(0, -100),
      'two pieces swapped': Buffer.concat([start, piece(1), piece(0), piece(2)]),
      'a piece twice': Buffer.concat([start, piece(0), piece(0), piece(1), piece(2)]),
      'more added': Buffer.concat([locked, piece(2)]),
      'a few bytes added': Buffer.concat([locked, Buffer.from('more')]),
      'nothing left': start,
    };
    for (const [what, bytes] of Object.entries(altered))
      await expect(open(bytes, f.key), what).rejects.toThrow('damaged');
    await expect(open(locked, randomBytes(32))).rejects.toThrow('damaged');
  });
  it('is the same when it is made in parts', async () => {
    const f = file();
    for (const size of [0, 1, PIECE * 2, PIECE * 4, PIECE * 4 + 9]) {
      const bytes = randomBytes(size);
      const parts: Buffer[] = [];
      for (let from = 0; from === 0 || from < size; from += PIECE * 2) {
        const part = bytes.subarray(from, from + PIECE * 2);
        parts.push(encryptPart(f, from, part, from + part.length === size));
      }
      expect(Buffer.concat(parts).equals(await gather(encrypt(of(bytes), f))), `${size}`).toBe(true);
    }
    for (const [from, length, last] of [
      [5, PIECE, false],
      [0, PIECE + 1, false],
      [0, 0, false],
    ] as const)
      expect(() => encryptPart(f, from, randomBytes(length), last)).toThrow('whole pieces');
  });
  it('is the same one Python reads', async () => {
    // Fixed on purpose: the Python tests open this file and must write exactly the same bytes
    const key = createHash('sha256').update('shared example').digest();
    const salt = createHash('sha256').update('salt').digest();
    const plain = Buffer.from(Array.from({ length: PIECE + 1000 }, (_, i) => i % 251));
    const locked = await gather(encrypt(of(plain), { version: 7, salt, key }));
    const at = join(import.meta.dirname, '../../../python/service/tests/example.cgf');
    if (process.env.CHURNGRID_WRITE_EXAMPLE) {
      mkdirSync(join(at, '..'), { recursive: true });
      writeFileSync(at, locked);
    }
    expect(readFileSync(at).equals(locked)).toBe(true);
  });
});

let t: TestDatabase;
let server: Awaited<ReturnType<typeof startObjects>>;
let s3: S3Client;
let store: Store;
let harbour: Required<Tenant>;
let tidewell: Required<Tenant>;
let Bucket = '';
let anchorsIn = '';
beforeAll(async () => {
  [t, server] = await startTogether([startDatabase(), startObjects()]);
  s3 = connectStorage(server.connection);
  ({ files: Bucket, anchors: anchorsIn } = server.buckets);
  for (let i = 0; i < 2; i++) await prepareBuckets(s3, { files: Bucket, anchors: anchorsIn });
  store = new Store({ s3, bucket: Bucket, vault: new Vault(new LocalKey(randomBytes(32))), db: t.db });
  harbour = await makeTenant(t.db, 'Harbour IT Support');
  tidewell = await makeTenant(t.db, 'Tidewell Payroll');
});
afterAll(async () => {
  s3?.destroy();
  await t?.stop();
});
const dataset = (): Item => ({ kind: 'dataset', dataset: newId('dataset') });

describe('stored files', () => {
  it('come back the same, with a fingerprint of the contents', async () => {
    const item = dataset();
    const bytes = randomBytes(300_000);
    expect(await store.write(harbour, item, bytes)).toEqual({
      size: 300_000,
      fingerprint: createHash('sha256').update(bytes).digest('hex'),
    });
    expect((await store.readAll(harbour, item)).equals(bytes)).toBe(true);
    await expect(store.readAll(harbour, item, 1000)).rejects.toThrow('larger');
  });
  it('can be large, without holding them in memory', async () => {
    const item = dataset();
    const piece = randomBytes(1024 * 1024);
    async function* sixty() {
      for (let i = 0; i < 60; i++) yield piece;
    }
    const { size, fingerprint } = await store.write(harbour, item, sixty());
    const hash = createHash('sha256');
    for await (const part of store.read(harbour, item)) hash.update(part);
    expect([size, hash.digest('hex')]).toEqual([60 * piece.length, fingerprint]);
    const from = 41 * piece.length + 123;
    expect((await store.readPart(harbour, item, from, 5000)).equals(piece.subarray(123, 5123))).toBe(true);
  });
  it('give any part on its own', async () => {
    const item = dataset();
    const bytes = randomBytes(PIECE * 2 + 500);
    await store.write(harbour, item, bytes);
    for (const [from, length] of [
      [0, 10],
      [PIECE - 5, 10],
      [PIECE * 2, 500],
      [0, bytes.length],
      [bytes.length, 0],
    ] as const)
      expect((await store.readPart(harbour, item, from, length)).equals(bytes.subarray(from, from + length))).toBe(
        true,
      );
    await expect(store.readPart(harbour, item, bytes.length - 5, 6)).rejects.toThrow('Outside');
  });
  it('hold nothing readable', async () => {
    const item = dataset();
    await store.write(harbour, item, Buffer.from('Harbour IT Support, 14 High Street'));
    const raw = await s3.send(new GetObjectCommand({ Bucket, Key: pathOf(harbour, item) }));
    expect(await raw.Body?.transformToString('latin1')).not.toContain('Harbour');
  });
  it('are never replaced', async () => {
    const item = dataset();
    await store.write(harbour, item, Buffer.from('first'));
    await expect(store.write(harbour, item, Buffer.from('second'))).rejects.toThrow();
    expect(String(await store.readAll(harbour, item))).toBe('first');
  });
  it('leave nothing behind when the source fails half way', async () => {
    const item = dataset();
    async function* broken() {
      yield randomBytes(12 * 1024 * 1024);
      throw new Error('the connection was lost');
    }
    await expect(store.write(harbour, item, broken())).rejects.toThrow('connection was lost');
    await expect(store.readAll(harbour, item)).rejects.toThrow(expect.objectContaining({ name: 'NoSuchFile' }));
  });
  it('cannot be reached by another tenant, even when copied into its folder', async () => {
    const item = dataset();
    await store.write(harbour, item, Buffer.from('ours'));
    await expect(store.readAll(tidewell, item)).rejects.toThrow(expect.objectContaining({ name: 'NoSuchFile' }));
    await store.write(tidewell, dataset(), Buffer.from('so that they have a key too'));
    const Key = pathOf(tidewell, item);
    await s3.send(new CopyObjectCommand({ Bucket, Key, CopySource: `${Bucket}/${pathOf(harbour, item)}` }));
    await expect(store.readAll(tidewell, item)).rejects.toThrow('damaged');
    // Nor moved to another name inside the same workspace
    const other = dataset();
    await s3.send(
      new CopyObjectCommand({ Bucket, Key: pathOf(harbour, other), CopySource: `${Bucket}/${pathOf(harbour, item)}` }),
    );
    await expect(store.readAll(harbour, other)).rejects.toThrow('damaged');
  });
  it('cannot be named from outside', () => {
    const bad = [
      { kind: 'dataset', dataset: '../../x' },
      { kind: 'dataset', dataset: newId('snapshot') },
      { kind: 'model', version: newId('modelVersion'), file: '../model' },
      { kind: 'snapshot', snapshot: newId('snapshot'), table: 'clients', part: 0 },
      { kind: 'snapshot', snapshot: newId('snapshot'), table: newId('table'), part: 256 },
    ] as unknown as Item[];
    for (const item of bad) expect(() => pathOf(harbour, item)).toThrow();
    expect(() => pathOf({ orgId: harbour.orgId, actor: harbour.actor }, dataset())).toThrow('workspace');
  });
  it('can be passed to a job, one file at a time', async () => {
    const item = dataset();
    await store.write(harbour, item, Buffer.from('for the engine'));
    const pass = await store.pass(harbour, item);
    const raw = Buffer.from(await (await globalThis.fetch(pass.url)).arrayBuffer());
    expect(String(await open(raw, Buffer.from(pass.key, 'base64')))).toBe('for the engine');
    expect(pass.size).toBe(14);
    const other = dataset();
    await store.write(harbour, other, Buffer.from('not for the engine'));
    const otherRaw = await s3.send(new GetObjectCommand({ Bucket, Key: pathOf(harbour, other) }));
    const bytes = Buffer.from((await otherRaw.Body?.transformToByteArray()) ?? []);
    await expect(open(bytes, Buffer.from(pass.key, 'base64'))).rejects.toThrow('damaged');
  });
  it('can be written by a job once, and by Python', async () => {
    const [from, to] = [dataset(), dataset()];
    const bytes = randomBytes(PIECE * 3 + 9);
    await store.write(harbour, from, bytes);
    const passes = [await store.pass(harbour, from), await store.passToWrite(harbour, to)];
    const run = () =>
      spawnSync(
        process.execPath,
        [
          'scripts/uv.mjs',
          'run',
          '--quiet',
          '--project',
          'python/service',
          'python',
          'python/service/tests/copy_file.py',
        ],
        { input: JSON.stringify(passes), encoding: 'utf8' },
      );
    const first = run();
    expect(first.stderr).toBe('');
    expect(JSON.parse(first.stdout)).toEqual({
      size: bytes.length,
      fingerprint: createHash('sha256').update(bytes).digest('hex'),
    });
    expect((await store.readAll(harbour, to)).equals(bytes)).toBe(true);
    // The same pass does not replace what is there
    expect(run().status).not.toBe(0);
  });
  it('can arrive in parts, in any order and more than once', async () => {
    const item: Item = { kind: 'upload', upload: newId('upload') };
    const size = 6 * 1024 * 1024;
    const bytes = randomBytes(size * 2 + 77);
    const arriving = await store.begin(harbour, item);
    const part = (number: number) => ({
      number,
      from: number * size,
      bytes: bytes.subarray(number * size, (number + 1) * size),
      last: number === 2,
    });
    const receipts: string[] = [];
    for (const n of [2, 0, 1, 0]) receipts[n] = await store.add(harbour, arriving, part(n));
    await expect(store.readAll(harbour, item)).rejects.toThrow();
    await store.finish(harbour, arriving, receipts);
    await store.finish(harbour, arriving, receipts);
    expect((await store.readAll(harbour, item)).equals(bytes)).toBe(true);
    expect((await store.pass(harbour, item)).size).toBe(bytes.length);

    const other = await store.begin(harbour, { kind: 'upload', upload: newId('upload') });
    await store.add(harbour, other, part(0));
    for (let i = 0; i < 2; i++) await store.giveUp(harbour, other);
    await expect(store.finish(harbour, other, receipts)).rejects.toThrow();
  });
  it('of a batch all go, also one that was never finished', async () => {
    const batch = (id: string, file: 'records.jsonl' | 'scores.csv') => ({ kind: 'batch', batch: id, file }) as const;
    const [mine, other] = [newId('batch'), newId('batch')];
    const part = { number: 0, from: 0, bytes: randomBytes(100), last: true };
    const begun = async (id: string) => {
      const arriving = await store.begin(harbour, batch(id, 'records.jsonl'));
      return { arriving, receipt: await store.add(harbour, arriving, part) };
    };
    const [gone, left] = [await begun(mine), await begun(other)];
    await store.write(harbour, batch(mine, 'scores.csv'), Buffer.from('row'));
    await store.removeBatch(harbour, mine);
    await expect(store.finish(harbour, gone.arriving, [gone.receipt])).rejects.toThrow();
    await expect(store.readAll(harbour, batch(mine, 'scores.csv'))).rejects.toThrow();
    await store.finish(harbour, left.arriving, [left.receipt]);
    expect((await store.readAll(harbour, batch(other, 'records.jsonl'))).equals(part.bytes)).toBe(true);
  });
  it('that was fetched for a connection goes too, when whoever fetched it died half way', async () => {
    const connection = newId('connection');
    const arriving = await store.begin(harbour, { kind: 'fetched', connection });
    const receipt = await store.add(harbour, arriving, { number: 0, from: 0, bytes: randomBytes(100), last: true });
    await store.removeLooks(harbour, connection);
    await expect(store.finish(harbour, arriving, [receipt])).rejects.toThrow();
  });
  it('all go with their workspace, and nobody else’s do', async () => {
    const tenant = await makeTenant(t.db, 'Fernhill Gyms');
    const kept = dataset();
    await store.write(harbour, kept, Buffer.from('kept'));
    for (let i = 0; i < 5; i++) await store.write(tenant, dataset(), Buffer.from('x'));
    const one = dataset();
    await store.write(tenant, one, Buffer.from('x'));
    await store.remove(tenant, one);
    // Parts of files that nobody finished are in no list, and have to go as well
    const begun = async (to: Tenant) => {
      const arriving = await store.begin(to, { kind: 'upload', upload: newId('upload') });
      const receipt = await store.add(to, arriving, { number: 0, from: 0, bytes: randomBytes(100), last: true });
      return () => store.finish(to, arriving, [receipt]);
    };
    const [theirs, ours] = [await begun(tenant), await begun(harbour)];
    expect(await store.removeWorkspace(tenant)).toBe(5);
    await expect(theirs()).rejects.toThrow();
    await ours();
    expect((await s3.send(new ListObjectsV2Command({ Bucket, Prefix: `org/${tenant.orgId}/` }))).KeyCount).toBe(0);
    expect(String(await store.readAll(harbour, kept))).toBe('kept');
  });
});

describe('locked anchors', () => {
  it('cannot be removed or changed, and show a chain that was rewritten', async () => {
    const tenant = await makeTenant(t.db, 'Larkspur Studios');
    const add = (text: string) => t.db.withTenant(tenant, (tx) => append(tx, tenant, { type: 'bands.saved', text }));
    await add('High risk starts at 40%');
    await add('High risk starts at 45%');
    const anchors = new LockedAnchors({ s3, bucket: anchorsIn, days: 1 });
    await anchorAll(t.db, anchors);
    expect(await compareWithAnchors(t.db, tenant, anchors)).toBeNull();

    const listed = await s3.send(new ListObjectVersionsCommand({ Bucket: anchorsIn }));
    const [locked] = listed.Versions ?? [];
    if (!locked?.Key || !locked.VersionId) throw new Error('No anchor was written');
    await expect(
      s3.send(new DeleteObjectCommand({ Bucket: anchorsIn, Key: locked.Key, VersionId: locked.VersionId })),
    ).rejects.toThrow();
    // Somebody with the storage password writes over it and hides it, then rewrites the chain in the database
    await s3.send(new PutObjectCommand({ Bucket: anchorsIn, Key: locked.Key, Body: '{"heads":[]}' }));
    await s3.send(new DeleteObjectCommand({ Bucket: anchorsIn, Key: locked.Key }));
    // Asking from today finds it, and from tomorrow does not
    expect(await anchors.read(new Date())).toHaveLength(1);
    expect(await anchors.read(new Date(Date.now() + 86_400_000))).toHaveLength(0);
    expect((await anchors.read()).flatMap((a) => a.heads.map((h) => h.chain))).toContain(tenant.workspaceId);
    await t.asAdmin((admin) => admin`delete from churngrid.ledger_entries where chain = ${tenant.workspaceId}`);
    await add('High risk starts at 90%');
    await add('High risk starts at 95%');
    expect(await compareWithAnchors(t.db, tenant, anchors)).toMatchObject({ chain: tenant.workspaceId, seq: 2 });
  });
});
