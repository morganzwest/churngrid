import { aOf, asks, bandsFor, PURPOSES, Question } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { differ, LINES, noteOn } from '../src/plain.ts';
import { freeName, worded } from '../src/questions.ts';

const { leave, late } = PURPOSES;

describe('the words of a question', () => {
  it('begin as one of a few, each of them complete', () => {
    for (const { question } of Object.values(PURPOSES)) expect(Question.parse(question)).toEqual(question);
    expect(asks(late.question)).toBe('Which accounts are likely to pay late in the next 30 days?');
  });
  it('take the right article', () => {
    const an = [
      'account',
      'invoice',
      'order',
      'hour',
      'end user',
      'umbrella',
      'uninsured driver',
      'usher',
      'SME',
      'MOT',
    ];
    const a = [
      'client',
      'deal',
      'user',
      'unit',
      'European office',
      'one-off order',
      'utility',
      'usual client',
      'VAT return',
      'UK client',
    ];
    expect(an.map(aOf)).toEqual(an.map((word) => `an ${word}`));
    expect(a.map(aOf)).toEqual(a.map((word) => `a ${word}`));
  });
  it('fit in the middle of a sentence, however they were typed', () => {
    const typed = { ...late.question, noun: ' Account ', nouns: 'Accounts', will: 'Pay late', past: 'VAT was late' };
    expect(worded(typed)).toMatchObject({ noun: 'account', nouns: 'accounts', will: 'pay late', past: 'VAT was late' });
  });
  it('say beside its own field what is missing', () => {
    const wrong = { ...leave.question, name: ' ', noun: 'x'.repeat(41), horizon: 45, value_months: null };
    const found = () => worded(wrong);
    expect(found).toThrow('Some of this needs changing.');
    try {
      found();
    } catch (e) {
      expect((e as { errors: object[] }).errors).toEqual([
        { field: 'name', message: 'Write this in a few words.' },
        { field: 'noun', message: 'Use at most 40 characters.' },
        { field: 'horizon', message: 'Choose how many days ahead it looks.' },
        { field: 'value_months', message: 'Write a whole number from 1 to 120.' },
      ]);
    }
    const hidden = () => worded({ ...leave.question, noun: 'cli\u202Eent', past: 'le\u0000ft' });
    expect(hidden).toThrow(
      expect.objectContaining({
        errors: ['noun', 'past'].map((field) => ({
          field,
          message: 'This holds a character that cannot be seen. Type it again.',
        })),
      }),
    );
    // Typed with an accent of its own, it is the same letter
    expect(worded({ ...leave.question, name: 'Cafe\u0301s' }).name).toBe('Caf\u00E9s');
    // Other systems call it by its name, and nothing would be left of this one
    expect(() => worded({ ...leave.question, name: '???' })).toThrow('Some of this needs changing.');
  });
  it('get a name that is still free', () => {
    expect(freeName('Clients who may leave', [])).toBe('Clients who may leave');
    expect(freeName('Clients who may leave', ['clients who may LEAVE', 'Clients who may leave 2'])).toBe(
      'Clients who may leave 3',
    );
  });
});

describe('a new version of a question', () => {
  it('says by itself what changed', () => {
    const { question } = leave;
    expect(noteOn(question, question)).toBeNull();
    expect(noteOn(question, { ...question, horizon: 60 })).toBe('Looks 60 days ahead instead of 90');
    expect(noteOn(question, { ...question, name: 'Going soon', noun: 'customer', value_months: 1 })).toBe(
      'Called “Going soon” instead of “Clients who may leave”. Counts 1 month instead of 12. Wording changed',
    );
  });
  it('is laid beside another in plain words', () => {
    const lines = LINES.question({ ...leave.question, horizon: 60 });
    expect(differ(LINES.question(leave.question), lines)).toEqual([
      {
        setting: 'Question',
        before: 'Which clients are likely to leave in the next 90 days?',
        after: 'Which clients are likely to leave in the next 60 days?',
      },
      { setting: 'Looks ahead', before: '90 days', after: '60 days' },
    ]);
  });
});

describe('bands that fit a common outcome', () => {
  it('stay where they are below 12 in 100', () => {
    expect([0, 0.03, 0.119].map(bandsFor)).toEqual([null, null, null]);
  });
  it('are whole percents, in order, and never beyond 90', () => {
    expect(bandsFor(0.12)).toEqual({ high: 0.3, medium: 0.1 });
    expect(bandsFor(0.34)).toEqual({ high: 0.55, medium: 0.35 });
    expect(bandsFor(1)).toEqual({ high: 0.9, medium: 0.85 });
    for (let rate = 0.12; rate <= 1; rate += 0.01) {
      const { high, medium } = bandsFor(rate) ?? { high: 0, medium: 1 };
      expect(medium).toBeLessThan(high);
      expect(Math.round(high * 100) / 100).toBe(high);
    }
  });
});
