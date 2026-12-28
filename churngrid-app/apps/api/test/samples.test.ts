/** The samples of the Guide, run as somebody would run them, against the real public API (T7.2). */
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PUBLIC_CALLS, type PublicCallName, samplesOf } from '@churngrid/contract';
import { badKey, Keys } from '@churngrid/keys';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePublic } from '../src/v1.ts';

const run = promisify(execFile);
/** On Windows the shell that came with Git. `bash` could be that of another system. */
const SHELL =
  process.platform === 'win32'
    ? join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/sh.exe')
    : 'sh';
const RUN = {
  curl: ['guide.sh', (file: string) => [SHELL, [file]]],
  python: [
    'guide.py',
    (file: string) => ['node', ['scripts/uv.mjs', 'run', '--project', 'python/contract', 'python', file]],
  ],
  js: ['guide.mjs', (file: string) => ['node', [file]]],
} as const satisfies Record<string, [string, (file: string) => [string, string[]]]>;

let t: TestDatabase;
let server: ReturnType<typeof serve>;
let address = '';
let key = '';
const folder = mkdtempSync(join(tmpdir(), 'churngrid-guide-'));
beforeAll(async () => {
  t = await startDatabase();
  const keys = new Keys(t.db);
  const harbour = await makeTenant(t.db);
  ({ key } = await keys.make(harbour, { name: 'Guide', can: ['scores:read'], days: 30, addresses: [] }));
  const app = new Hono().route('/v1', makePublic({ keys, proxies: 1, address: 'https://churngrid.example' }));
  await new Promise<void>((done) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => done());
  });
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server?.close();
  rmSync(folder, { recursive: true });
  await t?.stop();
});
const languages = Object.keys(RUN) as (keyof typeof RUN)[];
const cases = (Object.keys(PUBLIC_CALLS) as PublicCallName[]).flatMap((name) =>
  languages.map((l) => [name, l] as const),
);

describe('the Guide', () => {
  it.each(cases)('has a sample of %s in %s that works as it is', async (name, language) => {
    const [fileName, how] = RUN[language];
    const file = join(folder, fileName);
    writeFileSync(file, samplesOf(address, name)[language]);
    const [program, args] = how(file);
    const start = (CHURNGRID_KEY: string) =>
      run(program, args, {
        env: { ...process.env, CHURNGRID_KEY, PYTHONIOENCODING: 'utf-8' },
        cwd: join(import.meta.dirname, '../../..'),
      });
    const { stdout } = await start(key);
    expect(stdout).toContain('scores:read');
    expect(stdout).toContain('Harbour IT Support main');
    const failed = await start('cg_wrong').then(
      () => undefined,
      (error) => error as { code: number; stdout: string; stderr: string },
    );
    expect(failed?.code).toBeGreaterThan(0);
    expect(`${failed?.stdout}${failed?.stderr}`).toContain(badKey().message);
  });
  it('is answered with what the contract says, and nothing else', async () => {
    // biome-ignore lint/style/noRestrictedGlobals: a server on this machine
    const answer = await fetch(`${address}/v1/key`, { headers: { authorization: `Bearer ${key}` } });
    expect(PUBLIC_CALLS['GET /key'].answer.safeParse(await answer.json())).toMatchObject({ success: true });
  });
  it('is described at an address that needs no key', async () => {
    // biome-ignore lint/style/noRestrictedGlobals: a server on this machine
    const answer = await fetch(`${address}/v1/openapi.json`);
    expect(await answer.json()).toMatchObject({ openapi: '3.1.0', paths: { '/key': { get: {} } } });
  });
});
