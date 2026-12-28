import { describe, expect, it } from 'vitest';
import { isRange, within } from '../src/ranges.ts';

describe('an address list', () => {
  it.each(['203.0.113.7', '203.0.113.0/24', '2001:db8::/32', '2001:db8::1', '0.0.0.0/0', '10.0.0.5/8'])(
    'takes %s',
    (text) => expect(isRange(text)).toBe(true),
  );
  it.each([
    '',
    'harbour.example',
    '203.0.113',
    '203.0.113.7/33',
    '203.0.113.7/',
    '1.2.3.4/8/8',
    'fe80::1%eth0',
    '::/129',
    '::ffff:203.0.113.7/24',
    '::ffff:cb00:7107',
  ])('refuses “%s”', (text) => expect(isRange(text)).toBe(false));
  it.each([
    ['203.0.113.7', ['203.0.113.7'], true],
    ['203.0.113.8', ['203.0.113.7'], false],
    ['203.0.113.8', ['198.51.100.1', '203.0.113.0/24'], true],
    ['203.0.114.1', ['203.0.113.0/24'], false],
    ['2001:db8:1::9', ['2001:db8::/32'], true],
    ['2001:db9::9', ['2001:db8::/32'], false],
    ['198.51.100.1', ['::/0'], false],
    ['2001:db8::1', ['0.0.0.0/0'], false],
    // The same machine, as a server that speaks both kinds writes it
    ['::ffff:203.0.113.7', ['203.0.113.0/24'], true],
    [null, ['0.0.0.0/0'], false],
    ['unknown', ['0.0.0.0/0'], false],
  ])('%s against %j is %s', (address, ranges, yes) => expect(within(address, ranges)).toBe(yes));
});
