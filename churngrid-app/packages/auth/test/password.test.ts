import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { breachedList } from '../src/breached.ts';
import { checkPassword, hashPassword } from '../src/password.ts';
import { deviceName, looksLikeEmail } from '../src/secrets.ts';

describe('a stored password', () => {
  it('opens for the same words and nothing else', async () => {
    const stored = await hashPassword('otter candle bridge 42');
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(await checkPassword('otter candle bridge 42', stored)).toBe(true);
    expect(await checkPassword('otter candle bridge 43', stored)).toBe(false);
    expect(await checkPassword('otter candle bridge 42', null)).toBe(false);
    expect(await hashPassword('otter candle bridge 42')).not.toBe(stored);
  });
  it('is the same however the keyboard makes an accent', async () => {
    expect(await checkPassword('cafe\u0301 au lait 12', await hashPassword('café au lait 12'))).toBe(true);
  });
  it('matches another program’s Argon2id', async () => {
    // From the reference implementation: argon2 somesalt -id -t 2 -m 16 -p 1 -l 32, password "password"
    const known = '$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHQ$CTFhFdXPJO1aFaMaO6Mm5c8y7cJHAph8ArZWb2GRPPc';
    expect(await checkPassword('password', known)).toBe(true);
  });
});

describe('the list of stolen passwords', () => {
  const hash = createHash('sha1').update('stolen words').digest('hex').toUpperCase();
  it('is only told five characters of a fingerprint', async () => {
    const asked: string[] = [];
    const breached = breachedList(async (url) => {
      asked.push(url);
      return `${'0'.repeat(35)}:0\r\n${hash.slice(5)}:12\r\n`;
    });
    expect(await breached('stolen words')).toBe(true);
    expect(await breached('some other words')).toBe(false);
    expect(asked[0]).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
  });
  it('takes no notice of padding, and lets people in when it is down', async () => {
    expect(await breachedList(async () => `${hash.slice(5)}:0`)('stolen words')).toBe(false);
    const events: string[] = [];
    const down = breachedList(
      async () => {
        throw new Error('down');
      },
      (e) => events.push(e),
    );
    expect(await down('stolen words')).toBe(false);
    expect(events).toEqual(['breached-list-unreachable']);
  });
});

it('tells a slip from an email address', () => {
  for (const good of ['a@b.example', 'first.last+tag@sub.fernhill.example', 'jörg@müller.example'])
    expect(looksLikeEmail(good), good).toBe(true);
  for (const bad of [
    '',
    'fernhill',
    'a@b',
    'a b@c.example',
    'a@b.example\r\nBcc: x@y.example',
    '<a@b.example>',
    'a@b.example,c@d.example',
  ])
    expect(looksLikeEmail(bad), bad).toBe(false);
});
it('names a device', () => {
  expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Safari/604.1')).toBe(
    'Safari on iOS',
  );
  expect(deviceName(undefined)).toBe('Unknown browser');
});
