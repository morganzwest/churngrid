import { randomBytes } from 'node:crypto';
import { makeTokenKeys } from '@churngrid/tokens';
import { describe, expect, it } from 'vitest';
import { readSettings } from '../src/settings.ts';

const database = (password: string) => `postgres://churngrid_app:${password}@postgres:5432/churngrid`;
const good = {
  CHURNGRID_ADDRESS: 'https://churngrid.example',
  CHURNGRID_DATABASE_URL: database(randomBytes(24).toString('base64url')),
  CHURNGRID_TOKEN_PRIVATE_KEY: makeTokenKeys().privateKey,
  CHURNGRID_GUARD: 'http://guard:8080',
  CHURNGRID_ENGINE: 'http://engine:8000',
  CHURNGRID_READER: 'http://reader:8000',
  CHURNGRID_S3_KEY_ID: 'churngrid',
  CHURNGRID_S3_SECRET: randomBytes(24).toString('base64url'),
  CHURNGRID_KEY: randomBytes(32).toString('base64'),
};
describe('the settings of an installation', () => {
  it('are taken when every secret was made for it', () => {
    expect(readSettings(good).CHURNGRID_ADDRESS).toBe('https://churngrid.example');
  });

  it.each([
    ['CHURNGRID_DATABASE_URL', database('local-development-only')],
    ['CHURNGRID_DATABASE_URL', 'postgres://churngrid_app@postgres:5432/churngrid'],
    ['CHURNGRID_DATABASE_URL', 'nothing like an address'],
    ['CHURNGRID_S3_SECRET', 'local-development-only'],
    ['CHURNGRID_S3_SECRET', 'churngrid'],
    ['CHURNGRID_S3_SECRET', 'please-change-me-soon'],
    ['CHURNGRID_KEY', Buffer.alloc(32).toString('base64')],
    ['CHURNGRID_TOKEN_PRIVATE_KEY', ''],
  ])('are refused with a default or easy %s, without saying what it was', (name, value) => {
    const refused = () => readSettings({ ...good, [name]: value });
    expect(refused).toThrow(`Missing, not valid or easy to guess in infra/.env: ${name}`);
    if (value) expect(refused).not.toThrow(value);
  });
});
