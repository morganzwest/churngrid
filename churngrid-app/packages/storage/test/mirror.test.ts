import { randomBytes } from 'node:crypto';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { startObjects } from '@churngrid/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectStorage, Mirror, prepareBuckets } from '../src/index.ts';

let s3: S3Client;
let folder: string;
let names: { files: string; anchors: string };
beforeAll(async () => {
  s3 = connectStorage((await startObjects()).connection);
});
afterAll(() => s3?.destroy());
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'churngrid-mirror-'));
  names = await empty();
});
afterEach(() => rm(folder, { recursive: true, force: true }));
const empty = async () => {
  const id = randomBytes(6).toString('hex');
  const made = { files: `mirror-${id}`, anchors: `mirror-locked-${id}` };
  await prepareBuckets(s3, made);
  return made;
};
const put = (Key: string, Body: Uint8Array | string, Bucket = names.files) =>
  s3.send(new PutObjectCommand({ Bucket, Key, Body }));
const drop = (Key: string, Bucket = names.files) => s3.send(new DeleteObjectCommand({ Bucket, Key }));
const get = async (Bucket: string, Key: string) =>
  Buffer.from((await (await s3.send(new GetObjectCommand({ Bucket, Key }))).Body?.transformToByteArray()) ?? []);
const list = async (Bucket: string) =>
  ((await s3.send(new ListObjectsV2Command({ Bucket }))).Contents ?? []).map((o) => o.Key).sort();
const mirror = (locked = false) =>
  new Mirror({ s3, bucket: locked ? names.anchors : names.files, folder: join(folder, 'copy'), locked });
const minutes = (n: number) => new Date(Date.parse('2026-12-28T10:00:00Z') + n * 60_000);

describe('a second copy of storage', () => {
  it('has every file once, and is quick when nothing changed', async () => {
    await Promise.all(Array.from({ length: 30 }, (_, i) => put(`org/a/file-${i}`, randomBytes(1000 + i))));
    const m = mirror();
    expect(await m.round(minutes(0))).toMatchObject({ copied: 30, removed: 0, refused: 0 });
    expect(await m.round(minutes(2))).toMatchObject({ copied: 0, removed: 0, refused: 0 });
    // Somebody empties the folder under the running program
    await rm(join(folder, 'copy'), { recursive: true });
    m.lookAgain();
    expect(await m.round(minutes(3))).toMatchObject({ copied: 30, kept: 30 });
    // Nor does the program copy them all again after a restart
    expect(await mirror().round(minutes(4))).toMatchObject({ copied: 0, removed: 0, refused: 0 });
  });

  it('gives back what was there at any moment, the files deleted since included', async () => {
    const [first, second, third] = [randomBytes(5000), randomBytes(5000), randomBytes(5000)];
    const m = mirror();
    await put('org/a/kept', first);
    await put('org/a/deleted', second);
    await m.round(minutes(0));
    await drop('org/a/deleted');
    await put('org/a/later', third);
    expect(await m.round(minutes(2))).toMatchObject({ copied: 1, removed: 1, refused: 0 });

    const newest = await empty();
    expect(await new Mirror({ s3, bucket: newest.files, folder: join(folder, 'copy') }).back(minutes(2))).toBe(2);
    expect(await list(newest.files)).toEqual(['org/a/kept', 'org/a/later']);
    const older = await empty();
    await new Mirror({ s3, bucket: older.files, folder: join(folder, 'copy') }).back(minutes(1));
    expect(await list(older.files)).toContain('org/a/deleted');
    expect((await get(older.files, 'org/a/deleted')).equals(second)).toBe(true);
    expect((await get(older.files, 'org/a/kept')).equals(first)).toBe(true);
  });

  it('tells a file that was written again from one that was restored', async () => {
    const [first, second] = [randomBytes(5000), randomBytes(5000)];
    await put('org/a/file', first);
    await mirror().round(minutes(0));
    // Restored somewhere else: the same bytes with a new time
    names = await empty();
    await new Promise((next) => setTimeout(next, 2500));
    await mirror().back(minutes(0));
    expect(await mirror().round(minutes(2))).toMatchObject({ copied: 0, removed: 0, refused: 0 });
    // Deleted and written again, with the same length
    await new Promise((next) => setTimeout(next, 2500));
    await drop('org/a/file');
    await put('org/a/file', second);
    expect(await mirror().round(minutes(4))).toMatchObject({ copied: 1, removed: 0, refused: 0 });
    names = await empty();
    await mirror().back(minutes(3));
    expect((await get(names.files, 'org/a/file')).equals(first)).toBe(true);
  });

  it('forgets deleted files when backups expire, and nothing else', async () => {
    const m = mirror();
    await put('org/a/kept', randomBytes(50));
    await put('org/a/deleted', randomBytes(50));
    await m.round(minutes(0));
    await drop('org/a/deleted');
    await m.round(minutes(2));
    await m.expire(minutes(1));
    expect(await readdir(join(folder, 'copy', 'removed'))).toHaveLength(1);
    await m.expire(minutes(3));
    expect(await readdir(join(folder, 'copy', 'removed'))).toEqual([]);
    expect(await readdir(join(folder, 'copy', 'kept', 'org', 'a'))).toEqual(['kept']);
  });

  it('never leaves its folder, and takes no notice of files that it did not write', async () => {
    // The program that signs a request would tidy such a name away, so the list says what a thief might have stored
    const strange = {
      send: async (command: object) =>
        command instanceof ListObjectsV2Command
          ? {
              Contents: [
                { Key: '../../outside', Size: 1 },
                { Key: 'org/./x', Size: 1 },
                { Key: 'org//x', Size: 1 },
              ],
            }
          : { Body: Readable.from(['x']) },
    } as unknown as S3Client;
    const m = new Mirror({ s3: strange, bucket: 'files', folder: join(folder, 'copy') });
    expect(await m.round(minutes(0))).toMatchObject({ copied: 0, removed: 0, refused: 3 });
    await expect(access(join(folder, 'outside'))).rejects.toThrow('ENOENT');

    await put('org/a/kept', randomBytes(50));
    await mirror().round(minutes(0));
    for (const name of ['%2E%2E', '50%.txt', 'My notes.txt'])
      await writeFile(join(folder, 'copy', 'kept', 'org', name), 'not ours');
    expect(await mirror().round(minutes(2))).toMatchObject({ copied: 0, removed: 0, refused: 0 });
    expect(await mirror().back(minutes(2))).toBe(1);
  });

  it('takes the first of a fingerprint that was forged before it was ever copied', async () => {
    const key = 'anchors/2026-12-28T10:00:00.000Z.json';
    await put(key, '{"heads":["true"]}', names.anchors);
    await put(key, '{"heads":["forged"]}', names.anchors);
    await drop(key, names.anchors);
    const m = mirror(true);
    expect(await m.round(minutes(0))).toMatchObject({ copied: 1 });
    expect(await readFile((await m.newest(key))?.path ?? '', 'utf8')).toBe('{"heads":["true"]}');
  });

  it('keeps the first of each fingerprint, whatever is written over it or deleted, and locks it again', async () => {
    const key = 'anchors/2026-12-28T10:00:00.000Z.json';
    const m = mirror(true);
    await put(key, '{"heads":["true"]}', names.anchors);
    await m.round(minutes(0));
    await put(key, '{"heads":["forged"]}', names.anchors);
    await m.round(minutes(2));
    await drop(key, names.anchors);
    await m.round(minutes(4));
    const later = 'anchors/2026-12-28T11:00:00.000Z.json';
    await put(later, '{"heads":["later"]}', names.anchors);
    await m.round(minutes(6));
    expect((await m.newest(later))?.key).toBe(later);
    expect(await m.newest('anchors/2026-12-28T09:59:00.000Z.json')).toBeUndefined();
    const newest = await m.newest(key);
    expect(newest?.key).toBe(key);
    expect(await readFile(newest?.path ?? '', 'utf8')).toBe('{"heads":["true"]}');

    names = await empty();
    const lock = () => new Date(Date.now() + 86_400_000);
    expect(await mirror(true).back(minutes(6), { last: key, lock })).toBe(1);
    const { Versions = [] } = await s3.send(new ListObjectVersionsCommand({ Bucket: names.anchors }));
    const gone = s3.send(
      new DeleteObjectCommand({ Bucket: names.anchors, Key: key, VersionId: Versions[0]?.VersionId }),
    );
    await expect(gone).rejects.toThrow();
    // The later one is of a time that no longer counts, for whoever restores after this
    const after = mirror(true);
    expect((await after.newest(later))?.key).toBe(key);
    names = await empty();
    expect(await after.back(minutes(6))).toBe(2);
  });
});
