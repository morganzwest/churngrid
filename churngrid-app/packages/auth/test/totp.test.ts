import { randomBytes } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { base32, codeAt, fromBase32, newRecoveryCode, plainRecoveryCode, stepAt, stepOf } from '../src/totp.ts';

describe('codes', () => {
  it('match every SHA-1 example in RFC 6238', () => {
    const key = base32(Buffer.from('12345678901234567890'));
    // The RFC prints eight digits. Six are the last six of them
    const examples = {
      59: '94287082',
      1111111109: '07081804',
      1111111111: '14050471',
      1234567890: '89005924',
      2000000000: '69279037',
      20000000000: '65353130',
    };
    for (const [seconds, code] of Object.entries(examples))
      expect(codeAt(key, stepAt(new Date(Number(seconds) * 1000)))).toBe(code.slice(2));
  });
  it('allow a clock that is one step out, and no more', () => {
    const key = base32(randomBytes(20));
    const now = new Date('2026-03-02T09:00:00Z');
    const at = stepAt(now);
    for (const d of [-1, 0, 1]) expect(stepOf(key, codeAt(key, at + d), now)).toBe(at + d);
    const near = [-1, 0, 1].map((d) => codeAt(key, at + d));
    for (const d of [-3, -2, 2, 3]) {
      const code = codeAt(key, at + d);
      if (!near.includes(code)) expect(stepOf(key, code, now)).toBeUndefined();
    }
    for (const odd of ['', '12345', '1234567', '12 456', '١٢٣٤٥٦', 'abcdef'])
      expect(stepOf(key, odd, now)).toBeUndefined();
  });
  it('are made from a key that survives being typed', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 40 }), (bytes) => {
        expect([...fromBase32(base32(bytes))]).toEqual([...bytes]);
      }),
    );
  });
  it('for recovery can be typed with capitals, spaces or no dashes', () => {
    const code = newRecoveryCode();
    expect(code).toMatch(/^([a-z2-7]{4}-){3}[a-z2-7]{4}$/);
    expect(plainRecoveryCode(` ${code.toUpperCase().replaceAll('-', ' ')} `)).toBe(plainRecoveryCode(code));
  });
});
