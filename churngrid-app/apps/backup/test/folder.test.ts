import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Folder } from '../src/folder.ts';

const SEGMENTS = ['0000000100000000000000A1', '0000000100000000000000A2'] as const;
const key = () => randomBytes(32).toString('base64');
let path: string;
beforeEach(async () => {
  path = await mkdtemp(join(tmpdir(), 'churngrid-backup-'));
});
afterEach(() => rm(path, { recursive: true, force: true }));
const read = async (give: (into: Writable) => Promise<void>) => {
  const parts: Buffer[] = [];
  const into = new Writable({
    write(part, _, next) {
      parts.push(part);
      next();
    },
  });
  await give(into);
  return Buffer.concat(parts).toString();
};
const last = async () => SEGMENTS[1];
const text = 'Fernleigh Dental left in March. '.repeat(20_000);

describe('the folder of backups', () => {
  it('gives back what was put in, and nobody can read it there', async () => {
    const folder = new Folder(path, key());
    await folder.addLog(SEGMENTS[0], Readable.from([text]));
    expect(await read((into) => folder.readLog(SEGMENTS[0], into))).toBe(text);
    expect(await folder.logs()).toEqual([SEGMENTS[0]]);
    const [file = ''] = await readdir(join(path, 'wal'));
    const held = await readFile(join(path, 'wal', file));
    expect(held.includes('Fernleigh')).toBe(false);
    const other = new Folder(path, key());
    await expect(read((into) => other.readLog(SEGMENTS[0], into))).rejects.toThrow('CHURNGRID_BACKUP_KEY is not');
  });

  it('notices a changed byte, a file that was cut short and one put in the place of another', async () => {
    const folder = new Folder(path, key());
    for (const name of SEGMENTS) await folder.addLog(name, Readable.from([randomBytes(200_000)]));
    const [first = '', second = ''] = (await readdir(join(path, 'wal'))).map((name) => join(path, 'wal', name));
    const bytes = await readFile(first);
    const give = () => read((into) => folder.readLog(SEGMENTS[0], into));
    const changed = Buffer.from(bytes);
    changed[1000] = (changed[1000] ?? 0) ^ 1;
    await writeFile(first, changed);
    await expect(give()).rejects.toThrow('damaged');
    await writeFile(first, bytes.subarray(0, -1));
    await expect(give()).rejects.toThrow('damaged');
    await writeFile(first, bytes);
    await give();
    await rename(second, first);
    await expect(give()).rejects.toThrow('damaged');
  });

  it('leaves nothing behind when a copy fails half way', async () => {
    const folder = new Folder(path, key());
    async function* stops() {
      yield randomBytes(100_000);
      throw new Error('The connection was lost');
    }
    await expect(folder.addBase(Readable.from(stops()), SEGMENTS[0], last)).rejects.toThrow('The connection was lost');
    // Or when the program that makes it says so only at the very end
    const fails = () => Promise.reject(new Error('It ended badly'));
    await expect(folder.addBase(Readable.from([text]), SEGMENTS[0], fails)).rejects.toThrow('It ended badly');
    expect(await folder.bases()).toEqual([]);
    expect(await readdir(join(path, 'base'))).toEqual([]);
  });

  it('names a copy after the moment it was finished', async () => {
    const folder = new Folder(path, key());
    const before = Date.now();
    await folder.addBase(Readable.from([text]), SEGMENTS[0], last);
    const [base] = await folder.bases();
    if (!base) throw new Error('There is no copy');
    expect(base).toMatchObject({ segment: SEGMENTS[0], end: SEGMENTS[1] });
    expect(base.at.getTime()).toBeGreaterThanOrEqual(before);
    expect(await read((into) => folder.readBase(base, into))).toBe(text);
  });

  it('keeps its points, also when the computer stopped while one was written', async () => {
    const folder = new Folder(path, key());
    const point = { at: new Date('2026-12-27T10:00:00Z'), segment: SEGMENTS[0], bytes: 1000 };
    await folder.addPoint(point);
    await appendFile(join(path, 'points', '2026-12-27.jsonl'), '\n{"at":"2026-12-27T');
    const next = { ...point, at: new Date('2026-12-27T10:02:00Z') };
    await folder.addPoint(next);
    expect(await folder.points()).toEqual([point, next]);
  });

  it('believes no point that somebody else wrote or changed there', async () => {
    const folder = new Folder(path, key());
    await folder.addPoint({ at: new Date('2026-12-27T10:00:00Z'), segment: SEGMENTS[0], bytes: 1000 });
    expect(await folder.points()).toHaveLength(1);
    const [file = ''] = (await readdir(join(path, 'points'))).map((name) => join(path, 'points', name));
    const line = JSON.parse((await readFile(file, 'utf8')).trim());
    const forged = [
      { ...line, at: '2026-12-27T12:00:00.000Z' },
      { ...line, segment: SEGMENTS[1] },
      { ...line, segment: "'\nrestore_command = 'touch /tmp/x" },
      { ...line, proof: '' },
      { ...line, bytes: 1 },
      { at: line.at, segment: line.segment, bytes: line.bytes },
    ];
    await appendFile(file, forged.map((one) => `\n${JSON.stringify(one)}`).join(''));
    expect(await folder.points()).toHaveLength(1);
  });

  it('says so when the key is not the one that the backups were made with', async () => {
    const point = { at: new Date('2026-12-27T10:00:00Z'), segment: SEGMENTS[0], bytes: 1000 };
    await new Folder(path, key()).addPoint(point);
    await expect(new Folder(path, key()).points()).rejects.toThrow('CHURNGRID_BACKUP_KEY');
  });

  it('is not stopped by files that nobody could have written yet, or that are not its own', async () => {
    const folder = new Folder(path, key());
    await folder.addBase(Readable.from([text]), SEGMENTS[0], last);
    const at = new Date('2026-12-01T10:00:00Z');
    await folder.addDrill({ at, ok: true, faults: [] });
    const names = [`2099-01-01T00-00-00.000Z_${SEGMENTS[1]}`, `never_${SEGMENTS[1]}`, '2026-12-01T00-00-00.000Z_FF'];
    for (const name of names) await writeFile(join(path, 'base', `${name}.gz.enc`), '');
    for (const name of ['2099-01-01T00-00-00.000Z', 'notes']) await writeFile(join(path, 'drills', `${name}.json`), '');
    expect((await folder.bases()).map((b) => b.segment)).toEqual([SEGMENTS[0]]);
    expect(await folder.lastDrill()).toEqual({ at, ok: true, faults: [] });
    const next = new Date('2026-12-02T10:00:00Z');
    await folder.addDrill({ at: next, ok: false, faults: ['"ok": true'] });
    expect(await folder.lastDrill()).toEqual({ at: next, ok: false, faults: ['"ok": true'] });
  });

  it('believes no drill that somebody else wrote down', async () => {
    const folder = new Folder(path, key());
    const at = new Date('2026-12-01T10:00:00Z');
    await folder.addDrill({ at, ok: true, faults: [] });
    const [name = ''] = await readdir(join(path, 'drills'));
    const real = JSON.parse(await readFile(join(path, 'drills', name), 'utf8'));
    const forged = [
      { ...real, at: '2026-12-05T10:00:00.000Z' },
      { ...real, ok: false, faults: ['Run this: \u001b[2J'] },
      { ok: true, faults: [] },
      null,
      // What was true once does not become newer
      real,
    ];
    for (const [i, one] of forged.entries())
      await writeFile(join(path, 'drills', `2026-12-0${i + 4}T10-00-00.000Z.json`), JSON.stringify(one));
    expect(await folder.lastDrill()).toEqual({ at, ok: true, faults: [] });
    // Nor one of another installation
    expect(await new Folder(path, key()).lastDrill()).toBeUndefined();
  });

  it('looks past folders that the storage adds by itself', async () => {
    const folder = new Folder(path, key());
    const at = new Date('2026-12-01T10:00:00Z');
    await folder.addDrill({ at, ok: true, faults: [] });
    await folder.addPoint({ at, segment: SEGMENTS[0], bytes: 1000 });
    for (const name of ['points', 'drills']) await mkdir(join(path, name, '@eaDir'));
    expect(await folder.lastDrill()).toMatchObject({ at });
    expect(await folder.points()).toHaveLength(1);
  });

  it('forgets what is older than backups are kept', async () => {
    const folder = new Folder(path, key());
    for (const name of SEGMENTS) await folder.addLog(name, Readable.from([text]));
    await folder.addPoint({ at: new Date('2026-01-02T10:00:00Z'), segment: SEGMENTS[0], bytes: 1000 });
    await folder.addBase(Readable.from([text]), SEGMENTS[1], last);
    await folder.expire(35, new Date('2026-12-28T12:00:00Z'));
    expect(await folder.logs()).toEqual([SEGMENTS[1]]);
    expect(await folder.points()).toEqual([]);
    expect(await folder.bases()).toHaveLength(1);
    // Two more, much later
    await folder.addBase(Readable.from([text]), SEGMENTS[1], last);
    await folder.addBase(Readable.from([text]), SEGMENTS[1], last);
    const later = new Date(Date.now() + 86_400_000);
    await folder.expire(2, later);
    expect(await readdir(join(path, 'base'))).toHaveLength(3);
    const [first = ''] = (await readdir(join(path, 'base'))).sort();
    await rename(join(path, 'base', first), join(path, 'base', first.replace(/^[^_]+/, '2026-01-02T10-00-00.000Z')));
    await folder.expire(2, later);
    expect(await readdir(join(path, 'base'))).toHaveLength(2);
  });

  it('knows where a restored database went on, from the short file that PostgreSQL writes', async () => {
    const mine = key();
    const folder = new Folder(path, mine);
    const said = '1\t0/A2000148\tat restore point "churngrid 2026-12-27T10:00:00.000Z"\n';
    await folder.addLog('00000002.history', Readable.from([said]));
    for (const name of SEGMENTS) await folder.addLog(name, Readable.from([text]));
    const { segments, lines } = await folder.log();
    expect([...segments].sort()).toEqual(SEGMENTS);
    expect(lines.get(2)).toEqual([{ line: 1, until: 0xa2 }]);
    // One that somebody else put there, or that was damaged, stops nothing else
    for (const name of ['00000003.history', 'x.history']) await writeFile(join(path, 'wal', `${name}.gz.enc`), 'no');
    expect([...(await new Folder(path, mine).log()).lines.keys()]).toEqual([2]);
  });

  it('belongs to one database', async () => {
    const mine = key();
    expect(await new Folder(path, mine).claim('7234')).toBe(true);
    expect(await new Folder(path, mine).claim('7234')).toBe(false);
    await expect(new Folder(path, mine).claim('7235')).rejects.toThrow('another installation');
    await expect(new Folder(path, key()).claim('7234')).rejects.toThrow('another CHURNGRID_BACKUP_KEY');
  });

  it('asks for a real key', () => {
    for (const bad of ['', randomBytes(16).toString('base64'), Buffer.alloc(32).toString('base64')])
      expect(() => new Folder(path, bad)).toThrow('CHURNGRID_BACKUP_KEY');
  });
});
