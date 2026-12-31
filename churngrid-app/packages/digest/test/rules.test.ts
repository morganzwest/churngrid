import type { DigestSettings } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { nextSend } from '../src/clock.ts';
import { type Letter, type Listed, plain, write } from '../src/letter.ts';
import { type Choice, matched, type Person, same } from '../src/people.ts';

describe('when the next one goes out', () => {
  const next = (day: DigestSettings['day'], time: DigestSettings['time'], after: string) =>
    nextSend({ day, time }, new Date(after)).toISOString();
  it.each([
    ['later the same day', 'Monday', '08:00', '2026-01-05T07:59:59Z', '2026-01-05T08:00:00.000Z'],
    ['a week later once it is that time', 'Monday', '08:00', '2026-01-05T08:00:00Z', '2026-01-12T08:00:00.000Z'],
    ['in summer an hour earlier than in UTC', 'Friday', '16:00', '2026-07-01T12:00:00Z', '2026-07-03T15:00:00.000Z'],
    // The clocks go forward on 29 March and back on 25 October 2026, both at 01:00 UTC
    ['at the same time after they go forward', 'Monday', '08:00', '2026-03-23T08:00:00Z', '2026-03-30T07:00:00.000Z'],
    ['on the day they go forward', 'Sunday', '07:00', '2026-03-28T23:30:00Z', '2026-03-29T06:00:00.000Z'],
    ['at the same time after they go back', 'Monday', '08:00', '2026-10-19T07:00:00Z', '2026-10-26T08:00:00.000Z'],
    ['on the day they go back', 'Sunday', '07:00', '2026-10-24T22:30:00Z', '2026-10-25T07:00:00.000Z'],
    // In London it is Tuesday by then, although not in UTC
    ['by the day in London', 'Tuesday', '07:00', '2026-07-06T23:30:00Z', '2026-07-07T06:00:00.000Z'],
    ['over the end of a year', 'Thursday', '12:00', '2026-12-31T12:00:00Z', '2027-01-07T12:00:00.000Z'],
  ] as const)('is %s', (_, day, time, after, expected) => expect(next(day, time, after)).toBe(expected));
  it('is not on the day of the last one, whatever hour is chosen after it', () => {
    const after = (last: string, day: DigestSettings['day'], time: DigestSettings['time']) =>
      nextSend({ day, time }, new Date('2026-01-05T08:30:00Z'), new Date(last)).toISOString();
    expect(after('2026-01-05T07:00:00Z', 'Monday', '16:00')).toBe('2026-01-12T16:00:00.000Z');
    expect(after('2026-01-05T08:00:00Z', 'Tuesday', '07:00')).toBe('2026-01-06T07:00:00.000Z');
    expect(after('2025-12-29T08:00:00Z', 'Monday', '16:00')).toBe('2026-01-05T16:00:00.000Z');
  });
});

describe('who gets the list of an account manager', () => {
  const person = (id: string, name: string, active = true): Person => ({
    ...{ id, name, email: `${id}@harbour.example`, noMail: [], active },
  });
  const people = [
    ...[person('priya', 'Priya Nair'), person('tom', 'Tom Reed'), person('tom2', 'tom reed')],
    ...[person('sam', 'Sam Hill'), person('sam2', 'Sam Hill', false), person('old', 'Old Hand', false)],
  ];
  /** `off` for nobody, and null for somebody who has left. */
  const who = (manager: string, chosen: [string, string | null][] = []) => {
    const choices = chosen.map(([name, id]): [string, Choice] => [
      same(name),
      { userId: id === 'off' ? null : id, off: id === 'off' },
    ]);
    const { person, how } = matched([manager], new Map(choices), people).get(manager) ?? {};
    return [person?.id ?? null, how];
  };
  it('is whoever has the same name, however it is written', () => {
    expect(who('Priya Nair')).toEqual(['priya', 'name']);
    expect(who('  PRIYA  nair ')).toEqual(['priya', 'name']);
    expect(who('Priya N')).toEqual([null, 'nobody']);
  });
  it('is nobody while two people have the name, until somebody chooses', () => {
    expect(who('Tom Reed')).toEqual([null, 'several']);
    expect(who('Tom Reed', [['Tom Reed', 'tom2']])).toEqual(['tom2', 'chosen']);
  });
  it('is not the other one of two with one name because the first was suspended', () => {
    expect(who('Sam Hill')).toEqual([null, 'several']);
    expect(who('Old Hand')).toEqual([null, 'away']);
  });
  it('stays as it was chosen when the data writes the name in another way', () => {
    expect(who('PRIYA  NAIR', [['Priya Nair', 'tom']])).toEqual(['tom', 'chosen']);
    expect(who('priya nair', [['Priya Nair', 'off']])).toEqual([null, 'off']);
  });
  it('is whoever was chosen, and nobody else once they are not active', () => {
    expect(who('Priya Nair', [['Priya Nair', 'tom']])).toEqual(['tom', 'chosen']);
    expect(who('Priya Nair', [['Priya Nair', 'gone']])).toEqual([null, 'away']);
    expect(who('Priya Nair', [['Priya Nair', 'old']])).toEqual([null, 'away']);
    expect(who('Priya Nair', [['Priya Nair', null]])).toEqual([null, 'away']);
    expect(who('Priya Nair', [['Priya Nair', 'off']])).toEqual([null, 'off']);
  });
});

const row = (more: Partial<Listed> = {}): Listed => ({
  ...{ id: 'C-1', name: 'Alder Ltd', chance: 0.34, band: 'high', was: 0.26, value: 4200 },
  reasons: [
    { fact: 'a', label: 'Support Plan', kind: 'category', unit: 'none', value: 'None', points: 9 },
    { fact: 'b', label: 'Calls, last 90 days', kind: 'number', unit: 'count', value: 0, points: 4 },
    { fact: 'c', label: 'Seats', kind: 'number', unit: 'count', value: 3, points: 2 },
    { fact: 'd', label: 'Fee', kind: 'number', unit: 'money', value: 90, points: -3 },
  ],
  ...more,
});
const letter = (more: Partial<Letter> = {}) =>
  write({
    ...{ to: 'Priya Nair', managers: ['Priya Nair'], workspace: 'Harbour IT Support' },
    question: {
      ...{ name: 'Clients who may leave', noun: 'client', nouns: 'clients' },
      ...{ will: 'leave', past: 'left', stay: 'stayed', horizon: 90, value_months: 12 },
    },
    ...{ settings: { band: 'medium', names: true }, bands: { high: 0.25, medium: 0.1 } },
    ...{
      day: '2026-06-15',
      before: '2026-06-08',
      horizon: 90,
      version: 3,
      tested: true,
      rows: [row()],
      found: 3,
      value: 9000,
      unvalued: 0,
      test: false,
    },
    ...{ address: 'https://churngrid.example', page: 'w/ws_1/clients' },
    ...more,
  });

describe('the email', () => {
  it('says who is at risk, what changed and why, with links to nothing but ChurnGrid', () => {
    expect(letter()).toEqual({
      subject: '3 clients to look at this week',
      text: `Hello Priya Nair,

ChurnGrid works out from the data of Harbour IT Support which clients may leave. 3 of your clients are at medium or high risk.

Together they put £9,000 at risk: the chance to leave, times what each contract is worth. Scored on 15 June 2026.

1. Alder Ltd
   34% chance to leave within 90 days, high risk
   Up from 26% on 8 June 2026
   £4,200 at risk
   Raised most by Support Plan: None; Calls, last 90 days: 0

And 2 more. To see them, open ChurnGrid and choose Priya Nair under Filter.

Open ChurnGrid:
https://churngrid.example/w/ws_1/clients

The link only works after signing in. This email is about clients, so think before you forward it. To stop it, open Your account:
https://churngrid.example/account#emails

ChurnGrid
`,
    });
  });
  it('says once that nobody could test the version, whether anybody is at risk or not (FR-183)', () => {
    const said =
      'Scored on 15 June 2026.\n\nVersion 3 is untested: too few clients that left were in its test to say how good its scores are.\n\n';
    for (const more of [{}, { rows: [], found: 0, value: null }])
      expect(letter({ ...more, tested: false }).text.split(said)).toHaveLength(2);
    expect(letter().text).not.toContain('untested');
  });
  it('compares only with what there was a week ago', () => {
    expect(letter({ before: null }).text).not.toMatch(/Up|Down|change since/);
    expect(letter({ rows: [row({ was: null })] }).text).toContain('New since 8 June 2026');
    // What reads the same is no change
    expect(letter({ rows: [row({ was: 0.336 })] }).text).toContain('No change since 8 June 2026');
    expect(letter({ rows: [row({ was: 0.004 })] }).text).toContain('Up from Under 1% on 8 June 2026');
    expect(letter({ rows: [row({ was: 0.5 })] }).text).toContain('Down from 50% on 8 June 2026');
  });
  it('shows IDs where names are not wanted', () => {
    const { text } = letter({ settings: { band: 'medium', names: false } });
    expect(text).toContain('1. C-1\n');
    expect(text).not.toContain('Alder');
  });
  it('names the account manager when the list is of somebody else', () => {
    expect(letter({ managers: ['Tom Reed', 'T. Reed'] }).text).toContain(
      '3 of the clients of Tom Reed and T. Reed are',
    );

    expect(letter({ managers: ['Tom Reed', 'T. Reed'] }).text).toContain('choose Tom Reed or T. Reed under Filter.');
    // Their own name, written in another way
    expect(letter({ managers: ['PRIYA  NAIR'] }).text).toContain('3 of your clients are');
  });
  it('counts nobody as at risk when it is about any risk', () => {
    const { subject, text } = letter({
      ...{ settings: { band: 'all', names: true }, found: 40, rows: [row(), row({ id: 'C-2' })] },
    });
    expect(subject).toBe('The 2 clients most at risk this week');
    expect(text).toContain('It scored 40 of your clients. Start with the first one below.');
  });
  it('says for how many nobody knows what they are worth', () => {
    expect(letter({ unvalued: 1 }).text).toContain('For 1 client that is not known.');
    expect(letter({ value: null, unvalued: 3 }).text).not.toMatch(/£9|not known/);
  });
  it('says so when there is nobody to look at, and names no client', () => {
    const { subject, text } = letter({ rows: [], found: 0, value: null });
    expect(subject).toBe('No clients to look at this week');
    expect(text).toContain('None of your clients are at medium or high risk.');
    expect(text).not.toContain('forward');
  });
});

describe('text out of somebody’s data', () => {
  const hostile = [
    '<a href="https://evil.example/x">Click</a>',
    'Alder\r\nBcc: everybody@evil.example\r\n\r\nhttps://evil.example',
    'www.evil.example/pay',
    'pay@evil.example',
    '\u202egnp.live\u202c',
    'Alder\u2028https://evil.example\u0000\u0007',
    'evil．example',
    'evil․example or evil﹒example',
    `${'x'.repeat(5000)}.evil.example`,
    'java\u200bscript:alert(1)',
  ];
  it.each(hostile)('has no line, no link and no hidden sign of its own: %j', (name) => {
    const { subject, text } = letter({
      ...{ to: name, managers: [name], workspace: name, found: 1, tested: false },
      rows: [
        row({ name, reasons: [{ ...(row().reasons[0] as Listed['reasons'][number]), label: name, value: name }] }),
      ],
      question: {
        ...{ name, noun: name, nouns: name, will: name, past: name, stay: name },
        horizon: 90,
        value_months: 1,
      },
    });
    expect(subject).toMatch(/^[^\r\n\u2028\u2029]*$/);
    // As many lines as with any other name
    const usual = letter({ found: 1, tested: false, rows: [row({ reasons: row().reasons.slice(0, 1) })] }).text;
    expect(text.split(/\r\n|[\n\r\u2028\u2029]/)).toHaveLength(usual.split('\n').length);
    // What a mail program makes a link of, by itself or in the middle of a word
    const others = text.replaceAll(/https:\/\/churngrid\.example\/\S*/g, '');
    for (const words of [subject, others]) {
      expect(words).not.toMatch(/\w\.\w|:\/|@\w|www\.\w/i);
      expect(words.replaceAll('\u200b', '').replaceAll('\n', '')).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    }
    expect(text.length).toBeLessThan(2500);
  });
  it('leaves an ordinary name as it is', () => {
    for (const name of ["O'Brien & Sons (Leeds) Ltd.", 'Café Zoë', '株式会社', 'A. B. Smith'])
      expect(plain(name)).toBe(name);
    expect(plain('Booking.com Ltd').replaceAll('\u200b', '')).toBe('Booking.com Ltd');
  });
});
