import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { breachedList } from '../src/breached.ts';
import { Passwords } from '../src/password.ts';
import { deviceName, looksLikeEmail, normalEmail } from '../src/secrets.ts';

const passwords = new Passwords();
describe('a stored password', () => {
  it('opens for the same words and nothing else', async () => {
    const stored = await passwords.hash('otter candle bridge 42');
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(await passwords.check('otter candle bridge 42', stored)).toBe(true);
    expect(await passwords.check('otter candle bridge 43', stored)).toBe(false);
    expect(await passwords.check('otter candle bridge 42', null)).toBe(false);
    expect(await passwords.hash('otter candle bridge 42')).not.toBe(stored);
  });
  it('is the same however the keyboard makes an accent', async () => {
    expect(await passwords.check('cafe\u0301 au lait 12', await passwords.hash('café au lait 12'))).toBe(true);
  });
  it('matches another program’s Argon2id', async () => {
    // From the reference implementation: argon2 somesalt -id -t 2 -m 16 -p 1 -l 32, password "password"
    const known = '$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHQ$CTFhFdXPJO1aFaMaO6Mm5c8y7cJHAph8ArZWb2GRPPc';
    expect(await passwords.check('password', known)).toBe(true);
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
  for (const good of [
    'a@b.example',
    'first.last+tag@sub.fernhill.example',
    'jörg@müller.example',
    // Arabic, Devanagari with its vowel signs, Japanese, Greek, and an accent that is a sign of its own
    '\u0645\u0631\u06cc\u0645@b.example',
    '\u092e\u0940\u0930\u093e@b.example',
    '\u7530\u4e2d@b.example',
    '\u03bc\u03b1\u03c1\u03af\u03b1@b.example',
    'x\u0323\u0302@b.example',
  ])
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
it.each([
  ['a control character', '\u0007'],
  ['a later control character', '\u0085'],
  ['a soft hyphen', '\u00ad'],
  ['a space without width', '\u200b'],
  ['a joiner', '\u200d'],
  ['the opposite of one', '\u200c'],
  ['a change of direction', '\u202e'],
  ['the end of one', '\u2069'],
  ['a word joiner', '\u2060'],
  ['a byte order mark', '\ufeff'],
  ['a tag', '\u{e0061}'],
  ['a grapheme joiner', '\u034f'],
  ['a blank Korean letter', '\u115f'],
  ['another, which has two spellings', '\u3164'],
  ['a choice of how a sign looks', '\ufe0f'],
  ['one of the other choices', '\u{e0100}'],
  ['an empty Braille pattern', '\u2800'],
  ['a character for private use', '\ue000'],
])('takes no address with %s in it', (_, sign) => {
  // At the very ends a space of any kind is a slip, and is left out
  const ends = sign.trim() ? [`${sign}marta@b.example`] : [];
  for (const typed of [...ends, `mar${sign}ta@b.example`, `marta${sign}@b.example`])
    expect(looksLikeEmail(normalEmail(typed)), JSON.stringify(typed)).toBe(false);
});
it('names a device', () => {
  expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Safari/604.1')).toBe(
    'Safari on iOS',
  );
  expect(deviceName(undefined)).toBe('Unknown browser');
});
