import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newId } from '@churngrid/contract';
import { makeTokenKeys, TokenMaker } from '@churngrid/tokens';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Busy, Inside, Refused } from '../src/index.ts';

/** Our TypeScript client and tokens against the real Python server. */
const keys = makeTokenKeys();
let server: ChildProcess;
let engine: Inside;
beforeAll(async () => {
  const service = resolve(import.meta.dirname, '../../../python/service');
  const python = join(service, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  server = spawn(python, [join(service, 'tests/serve_sample.py'), keys.publicKey], {
    env: { ...process.env, PYTHONPATH: join(service, 'tests') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const port = await new Promise<string>((done, fail) => {
    server.stdout?.once('data', (d) => done(String(d).trim()));
    server.once('exit', () => fail(new Error('The sample server did not start')));
  });
  engine = new Inside(`http://127.0.0.1:${port}`);
});
afterAll(() => server?.kill());
const token = (kind: 'train' | 'score' | 'watch' | 'read', from = keys) =>
  new TokenMaker(from.privateKey).job(
    { for: 'engine', job: newId('job'), org: newId('organisation'), workspace: newId('workspace'), kind },
    60,
  );

describe('a private service', () => {
  it('says whether it is there', async () => {
    expect(await engine.answers()).toBe(true);
    expect(await new Inside('http://127.0.0.1:1').answers()).toBe(false);
  });
  it('does a job and passes on its progress', async () => {
    const progress: number[] = [];
    const last = await engine.job(token('train'), { a: 2, b: 3 }, { progress: (p) => progress.push(p) });
    expect(last).toMatchObject({ type: 'done', result: { sum: 5 } });
    expect(progress).toEqual([50]);
  });
  it('says why it could not', async () => {
    expect(await engine.job(token('score'), {})).toEqual({
      type: 'failed',
      problem: 'The table has no dates.',
      again: false,
    });
    expect(await engine.job(token('read'), {})).toMatchObject({
      type: 'failed',
      problem: 'This is not available yet.',
    });
    expect(await engine.job(token('train', makeTokenKeys()), {})).toMatchObject({
      problem: 'The token was not accepted.',
    });
  });
  it('answers a question at once, or says why not', async () => {
    expect(await engine.now(token('score'), { a: 2 })).toMatchObject({ sum: 3 });
    const refused = engine.now(token('score'), { a: -1 });
    await expect(refused).rejects.toThrow(Refused);
    await expect(refused).rejects.toThrow('This cannot be below zero.');
    await expect(engine.now(token('train'), { a: 2 })).rejects.toThrow('501');
  });
  it('stops when we stop', async () => {
    const note = join(mkdtempSync(join(tmpdir(), 'churngrid-inside-')), 'note');
    const stop = new AbortController();
    const asked = engine.job(token('watch'), { note }, { signal: stop.signal });
    asked.catch(() => {});
    await expect.poll(() => existsSync(note) && readFileSync(note, 'utf8'), { timeout: 10_000 }).toMatch(/^\d+$/);
    const child = Number(readFileSync(note, 'utf8'));
    stop.abort();
    await expect(asked).rejects.toThrow();
    const alive = () => {
      try {
        return process.kill(child, 0);
      } catch {
        return false;
      }
    };
    await expect.poll(alive, { timeout: 5000 }).toBe(false);
  });
  it('says when every place is taken, which is not a fault', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'churngrid-inside-'));
    const stop = new AbortController();
    const notes = ['one', 'two'].map((n) => join(folder, n));
    for (const note of notes) engine.job(token('watch'), { note }, { signal: stop.signal }).catch(() => {});
    await expect.poll(() => notes.every((n) => existsSync(n)), { timeout: 20_000 }).toBe(true);
    await expect(engine.job(token('train'), { a: 1, b: 1 })).rejects.toThrow(Busy);
    stop.abort();
  });
  it('is only ever on the private network', () => {
    expect(() => new Inside('https://engine.example')).toThrow('private network');
  });
});
