import { generateKeyPairSync, sign } from 'node:crypto';
import { newId } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { makeTokenKeys, TokenChecker, TokenMaker } from '../src/index.ts';

const keys = makeTokenKeys();
const at = Date.parse('2026-12-26T09:00:00Z');
const maker = new TokenMaker(keys.privateKey, () => at);
const later = (seconds: number) => new TokenChecker(keys.publicKey, () => at + seconds * 1000);
const org = newId('organisation');
const passage = () => maker.passage({ org, job: null, use: 'database', host: 'db.example', port: 5432 }, 60);

describe('a token', () => {
  it('opens until it ends, and not a second longer', () => {
    expect(later(59).passage(passage())).toMatchObject({ org, host: 'db.example', port: 5432, for: 'guard' });
    expect(() => later(60).passage(passage())).toThrow('not accepted');
  });
  it('is refused after any change, or from another key', () => {
    const good = passage();
    const [prefix, payload = '', signature = ''] = good.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const other = Buffer.from(JSON.stringify({ ...claims, host: 'else.example' })).toString('base64url');
    const stranger = generateKeyPairSync('ed25519').privateKey;
    const forged = sign(null, Buffer.from(`churngrid/token/v1\0${payload}`), stranger).toString('base64url');
    // Signed by the right key, but as something that is not one of our tokens
    const elsewhere = new TokenMaker(makeTokenKeys().privateKey, () => at);
    for (const bad of [
      '',
      'cg1',
      'cg1..',
      `${prefix}.${other}.${signature}`,
      `${prefix}.${payload}.${forged}`,
      `${prefix}.${payload}.`,
      `cg2.${payload}.${signature}`,
      `${good}.more`,
      'x'.repeat(5000),
      elsewhere.passage({ org, job: null, use: 'web', host: 'a.example', port: 443 }, 60),
    ])
      expect(() => later(0).passage(bad), bad.slice(0, 40)).toThrow('not accepted');
  });
  it('for a job does not open the way out', () => {
    const job = maker.job({ for: 'engine', job: newId('job'), org, workspace: newId('workspace'), kind: 'train' }, 60);
    expect(() => later(0).passage(job)).toThrow('not accepted');
  });
  it('cannot be made to last', () => {
    const claims = { org, job: null, use: 'web', host: 'a.example', port: 443 } as const;
    for (const seconds of [0, -1, 90_000, Number.NaN]) expect(() => maker.passage(claims, seconds)).toThrow('a day');
  });
});
