import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { guessable } from '../src/settings.ts';

const infra = join(import.meta.dirname, '..', '..', '..', 'infra');
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'churngrid-first-run-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const run = (args: string[] = [], input = '') => {
  const file = join(folder, '.env');
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(infra, 'first-run.mjs'), '--file', file, ...args],
    { input, encoding: 'utf8' },
  );
  const text = status === 0 ? readFileSync(file, 'utf8') : '';
  const lines = text.split('\n').filter((l) => l && !l.startsWith('#'));
  const made = Object.fromEntries(
    lines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^'(.*)'$/, '$1')]),
  );
  return { status, said: stdout + stderr, made };
};
const ANSWERS = ['--address', 'https://churngrid.example', '--backups', '/mnt/backups/churngrid'];

describe('the first run', () => {
  it('makes everything that Compose asks for, and no two secrets alike', () => {
    const { status, made } = run(ANSWERS);
    expect(status).toBe(0);
    const compose = readFileSync(join(infra, 'compose.yml'), 'utf8');
    const asked = new Set([...compose.matchAll(/\$\{(CHURNGRID_\w+):\?\}/g)].map((m) => m[1]));
    expect(Object.keys(made).sort()).toEqual([...asked].sort());
    const { CHURNGRID_ADDRESS, CHURNGRID_BACKUP_FOLDER, ...secrets } = made;
    expect([CHURNGRID_ADDRESS, CHURNGRID_BACKUP_FOLDER]).toEqual([
      'https://churngrid.example',
      '/mnt/backups/churngrid',
    ]);
    const values = Object.values(secrets);
    expect(new Set(values).size).toBe(values.length);
    expect(values.filter(guessable)).toEqual([]);
    // Another installation has other ones
    rmSync(join(folder, '.env'));
    const again = Object.values(run(ANSWERS).made);
    expect(values.filter((v) => again.includes(v))).toEqual([]);
  });

  it('says no secret aloud', () => {
    const { said, made } = run(ANSWERS);
    const { CHURNGRID_ADDRESS: _, CHURNGRID_BACKUP_FOLDER: __, ...secrets } = made;
    expect(Object.values(secrets).filter((v) => said.includes(v))).toEqual([]);
  });

  it('never replaces the secrets of an installation', () => {
    const { made } = run(ANSWERS);
    const again = run(ANSWERS);
    expect(again.status).toBe(1);
    expect(again.said).toContain('Nothing was changed');
    expect(readFileSync(join(folder, '.env'), 'utf8')).toContain(made.CHURNGRID_KEY);
  });

  it('asks again until an answer can be used', () => {
    const { status, made, said } = run([], 'churngrid.example\nhttps://churngrid.example/\nbackups\n/mnt/backups\n');
    expect(status).toBe(0);
    expect(made).toMatchObject({
      CHURNGRID_ADDRESS: 'https://churngrid.example',
      CHURNGRID_BACKUP_FOLDER: '/mnt/backups',
    });
    expect(said).toContain('Enter an address that begins with https://');
    expect(said).toContain('Enter the full path of a folder');
  });

  it.each([
    ['--address', 'http://churngrid.example'],
    ['--address', 'https://churngrid.example/app'],
    ['--address', 'https://user@churngrid.example'],
    ['--backups', 'backups'],
    ['--backups', "/mnt/o'brien"],
    ['--backups', 'D:\\Backups\\'],
  ])('stops at %s %s', (name, value) => {
    const other = name === '--address' ? ANSWERS.slice(2) : ANSWERS.slice(0, 2);
    expect(run([...other, name, value]).status).toBe(1);
  });

  it('writes nothing when the questions are not answered', () => {
    expect(run([], 'https://churngrid.example\n').status).toBe(1);
    expect(existsSync(join(folder, '.env'))).toBe(false);
  });
});

describe('Compose', () => {
  const services = parse(readFileSync(join(infra, 'compose.yml'), 'utf8'), { merge: true }).services;
  it('gives each program only the secrets that it uses', () => {
    const held = (name: string) => JSON.stringify(services[name].environment ?? {});
    for (const name of ['front', 'console', 'engine', 'reader', 'guard'])
      expect(held(name)).not.toMatch(/PASSWORD|SECRET|PRIVATE_KEY|BACKUP|CHURNGRID_KEY/);
    // Whoever takes over what writes the backups cannot open anything in them that ChurnGrid itself has sealed
    for (const name of ['backup', 'restore']) expect(held(name)).not.toMatch(/CHURNGRID_KEY|TOKEN/);
    for (const name of ['api', 'worker']) expect(held(name)).not.toMatch(/ADMIN|OWNER|BACKUP/);
    // Only what erases may sign in as the role that can, apart from what makes that role
    const erases = Object.keys(services).filter((name) => held(name).includes('PRIVACY'));
    expect(erases.sort()).toEqual(['prepare', 'worker']);
  });
});
