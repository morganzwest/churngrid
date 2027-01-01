import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { postgresServer } from '../src/containers.ts';
import { fetchImages, IMAGES } from '../src/images.ts';

let folder = '';
const asked = () => readFileSync(join(folder, 'asked'), 'utf8').trim().split('\n');
const said = () => vi.mocked(process.stderr.write).mock.calls.flat().join('');

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'churngrid-docker-'));
  // Windows starts only an .exe by its bare name, so the stand-in is node itself under another name. A link would not do:
  // node would go by the name of what it leads to
  copyFileSync(process.execPath, join(folder, process.platform === 'win32' ? 'docker.exe' : 'docker'));
  vi.stubEnv('PATH', `${folder}${delimiter}${process.env.PATH}`);
  vi.stubEnv('NODE_OPTIONS', `--import ${pathToFileURL(join(import.meta.dirname, 'docker.mjs')).href}`);
  vi.stubEnv('STAND_IN', folder);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('The images of the test servers', () => {
  it('may take longer to download than a server may take to start', async () => {
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + (existsSync(join(folder, 'image')) ? 600_000 : 0));
    expect(await postgresServer()).toBe(41234);
    expect(asked().filter((line) => /^(image|pull|run)/.test(line))).toEqual([
      'image inspect',
      'pull --quiet',
      'run --detach',
    ]);
    expect(said()).toContain('Downloading postgres:18-alpine.');
  });

  it('are not downloaded again', async () => {
    writeFileSync(join(folder, 'image'), '');
    await fetchImages([IMAGES.postgres]);
    expect(asked()).toEqual(['image inspect']);
    expect(said()).toBe('');
  });

  it('say why they could not be downloaded, and do not wait for ever', async () => {
    vi.stubEnv('STAND_IN_PULL', 'refused');
    await expect(fetchImages([IMAGES.vault])).rejects.toThrow(
      'hashicorp/vault:1.21 could not be downloaded. no such host',
    );
    vi.stubEnv('STAND_IN_PULL', 'endless');
    await expect(fetchImages([IMAGES.vault], 1500)).rejects.toThrow('It took too long.');
  });
});
