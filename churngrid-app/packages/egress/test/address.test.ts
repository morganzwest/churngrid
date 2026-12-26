import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { AddressRules, portOk } from '../src/index.ts';

const rules = new AddressRules();

describe('addresses', () => {
  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '93.184.216.34',
    '172.15.0.1',
    '172.32.0.1',
    '100.63.0.1',
    '100.128.0.1',
    '223.255.255.1',
    '2606:4700:4700::1111',
    '2a00:1450:4009:81f::200e',
    '::ffff:8.8.8.8',
    '64:ff9b::808:808',
  ])('may be %s', (address) => expect(rules.ok(address)).toBe(true));
  it.each([
    ['this machine', '127.0.0.1'],
    ['this machine, another way', '127.255.255.254'],
    ['this network', '0.0.0.0'],
    ['private', '10.0.0.1'],
    ['private', '172.16.0.1'],
    ['private', '172.31.255.255'],
    ['private', '192.168.1.1'],
    ['shared', '100.64.0.1'],
    ['cloud metadata', '169.254.169.254'],
    ['cloud metadata', '100.100.100.200'],
    ['cloud metadata', '168.63.129.16'],
    ['cloud metadata', '192.0.0.192'],
    ['cloud metadata', 'fd00:ec2::254'],
    ['multicast', '224.0.0.1'],
    ['reserved', '240.0.0.1'],
    ['broadcast', '255.255.255.255'],
    ['examples', '192.0.2.1'],
    ['testing', '198.18.0.1'],
    ['nothing', '::'],
    ['this machine', '::1'],
    ['this machine, inside IPv6', '::ffff:127.0.0.1'],
    ['this machine, inside IPv6 in hex', '::ffff:7f00:1'],
    ['metadata, inside IPv6', '::ffff:a9fe:a9fe'],
    ['private, inside IPv6, old form', '::10.0.0.1'],
    ['private, translated', '64:ff9b::a00:1'],
    ['translated, private use', '64:ff9b:1::1'],
    ['6to4 around a private address', '2002:a00:1::'],
    ['Teredo', '2001:0:4136:e378:8000:63bf:3fff:fdd2'],
    ['unique local', 'fc00::1'],
    ['unique local', 'fd12:3456::1'],
    ['link-local', 'fe80::1'],
    ['link-local with a zone', 'fe80::1%eth0'],
    ['site-local', 'fec0::1'],
    ['multicast', 'ff02::1'],
    ['examples', '2001:db8::1'],
    ['examples', '3fff::1'],
    ['not an address', 'localhost'],
    ['not an address', ''],
    ['written oddly', '0x7f000001'],
    ['written oddly', '2130706433'],
    ['written oddly', '127.1'],
    ['written oddly', '010.0.0.1'],
  ])('may not be %s: %s', (_, address) => expect(rules.ok(address)).toBe(false));

  it('are judged the same however they are written inside IPv6', () => {
    fc.assert(
      fc.property(fc.ipV4(), (four) => {
        const [a = 0, b = 0, c = 0, d = 0] = four.split('.').map(Number);
        const hex = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
        for (const six of [`::ffff:${four}`, `::ffff:${hex}`, `0:0:0:0:0:ffff:${hex}`, `64:ff9b::${hex}`])
          if (rules.ok(six) !== rules.ok(four)) return false;
        return true;
      }),
      { numRuns: 500 },
    );
  });
  it('can include a named private range, but never this machine or cloud metadata', () => {
    const own = new AddressRules(['10.20.0.0/16', 'fd00::/8']);
    expect(own.ok('10.20.3.4')).toBe(true);
    expect(own.ok('::ffff:10.20.3.4')).toBe(true);
    expect(own.ok('10.21.0.1')).toBe(false);
    expect(own.ok('fd12::1')).toBe(true);
    for (const never of ['127.0.0.1', '169.254.169.254', 'fd00:ec2::254', '::1']) expect(own.ok(never)).toBe(false);
  });
  it.each([
    '0.0.0.0/0',
    '10.0.0.0/7',
    '127.0.0.0/8',
    '169.254.0.0/16',
    '172.16.0.0/11',
    '192.168.0.0/15',
    '8.8.8.0/24',
    '::/0',
    '10.0.0.0',
    '10.0.0.0/8/8',
    'everything',
  ])('cannot be opened up with %s', (range) => expect(() => new AddressRules([range])).toThrow());
});

describe('ports', () => {
  it('follow what the connection is for', () => {
    for (const port of [5432, 3306, 1433, 6543, 25060, 33060]) expect(portOk('database', port), `${port}`).toBe(true);
    for (const port of [22, 25, 80, 443, 445, 1023, 2375, 3389, 5900, 5901, 6443, 8080, 0, 70_000])
      expect(portOk('database', port), `${port}`).toBe(false);
    expect([443, 8443, 80, 22, 5432].map((p) => portOk('web', p))).toEqual([true, true, false, false, false]);
    expect([443, 9000, 80, 3389].map((p) => portOk('storage', p))).toEqual([true, true, false, false]);
  });
});
