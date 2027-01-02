import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { S3Client } from '@aws-sdk/client-s3';
import { newId } from '@churngrid/contract';
import { startObjects } from '@churngrid/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  connectStorage,
  NoteCopies,
  type NoteKind,
  type NoteName,
  NoteShelf,
  nameOfNote,
  prepareBuckets,
  readNoteName,
} from '../src/index.ts';

const ORG = newId('organisation');
const DAY = 86_400_000;
const AT = new Date('2026-12-28T10:00:00Z');
const name = (number: number, kind: NoteKind = 'key-closed', more: Partial<NoteName> = {}) =>
  nameOfNote({ number, at: AT, org: ORG, kind, request: null, ...more });

describe('the name of a note', () => {
  it('can be read again, and says no more than it has to', () => {
    const request = newId('recordRequest');
    const made = name(42, 'erasure', { request });
    expect(made).toBe(`000000000042.20261228T100000Z.${ORG}.erasure.${request}`);
    expect(readNoteName(made)).toEqual({ number: 42, at: AT, org: ORG, kind: 'erasure', request });
    expect(readNoteName(name(1))).toMatchObject({ number: 1, kind: 'key-closed', request: null });
  });
  it.each([
    'last',
    'missing',
    '',
    '../last',
    `${name(1)}.part`,
    name(1).replace('key-closed', 'key-stolen'),
    name(1).slice(1),
  ])('%s is none', (other) => expect(readNoteName(other)).toBeUndefined());
});

let s3: S3Client;
let folder: string;
let shelf: NoteShelf;
beforeAll(async () => {
  s3 = connectStorage((await startObjects()).connection);
});
afterAll(() => s3?.destroy());
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'churngrid-notes-'));
  shelf = await empty();
});
afterEach(() => rm(folder, { recursive: true, force: true }));
const empty = async () => {
  const id = randomBytes(6).toString('hex');
  const notes = `notes-${id}`;
  await prepareBuckets(s3, { files: `notes-files-${id}`, anchors: `notes-locked-${id}`, notes });
  return new NoteShelf({ s3, bucket: notes });
};
const copies = (of = shelf) => new NoteCopies({ shelf: of, folder: join(folder, 'notes') });
const names = async (of = shelf, after = 0) => (await of.after(after)).map((n) => n.name);
const write = async (...all: string[]) => {
  for (const one of all) await shelf.put(one, Buffer.from(`sealed ${one}`));
  await shelf.setLast(readNoteName(all.at(-1) ?? '')?.number ?? 0);
};

describe('the list of what a restore may not undo', () => {
  it('gives them in order from any number, and never writes over one', async () => {
    expect([await shelf.last(), await shelf.isMissing(), await names()]).toEqual([undefined, false, []]);
    const all = [name(9), name(10, 'erasure', { request: newId('recordRequest') }), name(11, 'member-removed')];
    await write(...all.toReversed(), name(12));
    expect(await names()).toEqual([...all, name(12)]);
    expect(await names(shelf, 9)).toEqual([...all.slice(1), name(12)]);
    expect(await names(shelf, 12)).toEqual([]);
    expect(await shelf.last()).toBe(12);
    await expect(shelf.put(name(9), Buffer.from('another'))).rejects.toThrow();
    await shelf.putBack(name(9), Buffer.from('another'));
    expect((await shelf.get(name(9)))?.toString()).toBe(`sealed ${name(9)}`);
    expect(await shelf.get(name(13))).toBeUndefined();
  });

  it('has a second copy beside the backups, which nobody else can open', async () => {
    await write(name(1), name(2));
    await copies().round();
    await write(name(3));
    await copies().round();
    expect((await readdir(join(folder, 'notes'))).sort()).toEqual([name(1), name(2), name(3), 'last'].sort());
    if (process.platform !== 'win32') {
      expect((await stat(join(folder, 'notes'))).mode & 0o777).toBe(0o700);
      expect((await stat(join(folder, 'notes', name(1)))).mode & 0o777).toBe(0o600);
    }
  });

  it('is whole again from either place, whichever has more', async () => {
    await write(name(1), name(2));
    await copies().round();
    // On another machine, with nothing but the folder
    const other = await empty();
    expect((await copies(other).back())?.map((n) => n.name)).toEqual([name(1), name(2)]);
    expect(await other.last()).toBe(2);
    expect((await other.get(name(2)))?.toString()).toBe(`sealed ${name(2)}`);
    // The bucket is still there, and has one that was not copied yet
    await write(name(3));
    expect((await copies().back())?.map((n) => n.number)).toEqual([1, 2, 3]);
    expect(await shelf.last()).toBe(3);
    expect(await shelf.isMissing()).toBe(false);
  });
  it('says so when there is none in either place', async () => {
    expect(await copies().back()).toBeUndefined();
    expect(await shelf.isMissing()).toBe(true);
    await shelf.setMissing(false);
    expect(await shelf.isMissing()).toBe(false);
  });

  it('forgets in both places what no backup can bring back, and not a day too early', async () => {
    const from = (days: number) => new Date(AT.getTime() - days * DAY);
    await write(name(1, 'key-closed', { at: from(3) }), name(2, 'key-closed', { at: from(1) }), name(3));
    await copies().round();
    await copies().expire(from(0.5));
    const left = [name(2, 'key-closed', { at: from(1) }), name(3)];
    expect(await names()).toEqual(left);
    expect((await readdir(join(folder, 'notes'))).sort()).toEqual([...left, 'last'].sort());
    // The count goes on from where it was
    expect(await shelf.last()).toBe(3);
  });

  it('is copied again when the program stopped in the middle of one', async () => {
    await write(name(1));
    await copies().round();
    await writeFile(join(folder, 'notes', `${name(2)}.part`), 'hal');
    await write(name(2));
    await copies().round();
    expect((await readdir(join(folder, 'notes'))).sort()).toEqual([name(1), name(2), 'last'].sort());
  });
});
