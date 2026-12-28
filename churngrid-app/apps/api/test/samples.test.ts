/** The samples of the Guide, run as somebody would run them, against the real public API (T7.2). */
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PUBLIC_CALLS, type PublicCall, type PublicCallName, samplesOf } from '@churngrid/contract';
import { badKey, Keys } from '@churngrid/keys';
import { Lists } from '@churngrid/scores';
import { startDatabase, type TestDatabase } from '@churngrid/testing';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { standIn, twoRuns } from '../../../packages/scores/test/runs.ts';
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
const { sent, ...services } = standIn();
let key = '';
const folder = mkdtempSync(join(tmpdir(), 'churngrid-guide-'));
beforeAll(async () => {
  t = await startDatabase();
  const keys = new Keys(t.db);
  const { who: harbour } = await twoRuns(t.db);
  ({ key } = await keys.make(harbour, {
    ...{ name: 'Guide', days: 30, addresses: [] },
    can: ['scores:write', 'scores:read', 'records:write', 'models:read'],
  }));
  const app = new Hono().route(
    '/v1',
    makePublic({ keys, lists: new Lists(t), ...services, proxies: 1, address: 'https://churngrid.example' }),
  );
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
/** What only a good answer has in it. */
const SAYS: Record<PublicCallName, string> = {
  'GET /key': 'Harbour IT Support main',
  'POST /goals/{goal}/scores': 'scr_',
  'GET /goals/{goal}/scores/{record_id}': 'Fact 1',
  'POST /goals/{goal}/batches': 'bat_',
  'GET /goals/{goal}/batches/{batch}': 'NEW-2',
  'GET /goals/{goal}/runs': 'data_up_to',
  'GET /goals/{goal}/runs/{run}/scores': 'Support plan',
  'PUT /tables/{table}/records/{id}': 'Clients',
  'GET /goals/{goal}/models': 'riskiest_tenth',
};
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
    expect(stdout).toContain(SAYS[name]);
    const failed = await start('cg_wrong').then(
      () => undefined,
      (error) => error as { code: number; stdout: string; stderr: string },
    );
    expect(failed?.code).toBeGreaterThan(0);
    expect(`${failed?.stdout}${failed?.stderr}`).toContain(badKey().message);
  });
  it('sends a line for each of many records in every language', () => {
    const { send } = PUBLIC_CALLS['POST /goals/{goal}/batches'];
    expect(sent).toHaveLength(languages.length);
    for (const { text } of sent) expect(text.split('\n').map((line) => JSON.parse(line))).toEqual(send);
  });
  it.each(Object.keys(SAYS) as PublicCallName[])('has an answer to %s as the contract says', async (name) => {
    const [, url = ''] = /"(http[^"]+)"/.exec(samplesOf(address, name).curl) ?? [];
    const { send }: PublicCall = PUBLIC_CALLS[name];
    // biome-ignore lint/style/noRestrictedGlobals: a server on this machine
    const answer = await fetch(url, {
      method: name.split(' ')[0] ?? '',
      headers: { authorization: `Bearer ${key}` },
      ...(send ? { body: JSON.stringify(send) } : {}),
    });
    expect(PUBLIC_CALLS[name].answer.safeParse(await answer.json())).toMatchObject({ success: true });
  });
  it('is described at an address that needs no key', async () => {
    // biome-ignore lint/style/noRestrictedGlobals: a server on this machine
    const answer = await fetch(`${address}/v1/openapi.json`);
    expect(await answer.json()).toMatchObject({ openapi: '3.1.0', paths: { '/key': { get: {} } } });
  });
});
