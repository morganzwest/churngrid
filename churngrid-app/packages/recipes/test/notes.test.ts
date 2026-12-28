import type { ColumnType, DataMap } from '@churngrid/contract';
import { expect, it } from 'vitest';
import { type NewQuestion, namedIn, notForJev } from '../src/notes.ts';

const about = (question: string, more: Partial<NewQuestion> = {}): NewQuestion => ({
  table: 'tbl_1',
  column: 'Notes',
  name: 'Mood',
  ask: 'yes_no',
  question,
  choices: [],
  ...more,
});
const LEVELS = ['It can wait', 'This week', 'Today', 'It holds work up', 'Work has stopped'];

it.each([
  'Will this client leave?',
  'How likely is the client to cancel?',
  'Is there a risk that they churn?',
  'Are they going to renew?',
  'Is this client about to leave?',
  'Does the client plan to leave us?',
])('leaves the prediction to the model: %s', (question) =>
  expect(notForJev(about(question))).toEqual({
    field: 'question',
    message: 'Ask what the note says. ChurnGrid works out what may happen.',
  }),
);
it.each(['How many tickets does the note mention?', 'When does the contract end?', 'What date is given?'])(
  'refuses what Jev is weak at: %s',
  (question) => expect(notForJev(about(question))?.message).toMatch(/^Jev is weak at sums, dates and counting/),
);
it.each([
  'Does the client sound unhappy with the service in this note?',
  'Does the client say that they want to cancel?',
  'Does the client mention another supplier?',
  'Was a renewal discussed?',
  'Does the client say they may cancel?',
])('takes a question about what the note says: %s', (question) => expect(notForJev(about(question))).toBeUndefined());

it('knows which columns hold names, and never takes notes for them', () => {
  const columns: [string, ColumnType][] = [
    ['Client ID', 'id'],
    ['Firm', 'text'],
    ['Looked after by', 'category'],
    ['Contact', 'text'],
    ['Client notes', 'text'],
    ['About the account', 'text'],
    ['Company Number', 'number'],
    ['Plan', 'category'],
  ];
  const names = (map: Pick<DataMap, 'main' | 'id' | 'name' | 'owner'>) =>
    namedIn(
      'tbl_1',
      columns.map(([name, type]) => ({ name, type })),
      [map as DataMap],
      [{ table: 'tbl_1', column: 'About the account' }],
    ).map((c) => `${c.name}${c.person ? ', people' : ''}`);
  const people = ['Looked after by, people', 'Contact, people'];
  expect(names({ main: 'tbl_1', id: 'Client ID', name: 'Firm', owner: 'Looked after by' })).toEqual([
    'Firm',
    ...people,
  ]);
  // A table without IDs goes by its names
  expect(names({ main: 'tbl_1', id: 'Firm', name: null, owner: 'Looked after by' })).toEqual([
    'Client ID',
    'Firm',
    ...people,
  ]);
  expect(names({ main: 'tbl_2', id: 'Firm', name: null, owner: null })).toEqual(['Client ID', 'Contact, people']);
});

it('needs answers that fit the kind of question', () => {
  const choice = (...choices: string[]) => notForJev(about('What is it about?', { ask: 'choice', choices }))?.message;
  expect(choice('Price', 'Service')).toBeUndefined();
  expect(choice('Price')).toBe('Give two to ten answers, one per line.');
  expect(choice(...Array.from({ length: 11 }, (_, n) => `Answer ${n}`))).toBe('Give two to ten answers, one per line.');
  expect(choice('Price', 'A'.repeat(61))).toBe('Use at most 60 characters for each.');
  expect(choice('Price', 'price')).toBe('Two of the answers are the same.');
  const score = (choices: string[]) => notForJev(about('How urgent is it?', { ask: 'score', choices }))?.message;
  expect(score(LEVELS)).toBeUndefined();
  for (const wrong of [LEVELS.slice(1), ['1', '2', '3', '4', '5']])
    expect(score(wrong)).toBe('Say in words what each of the five scores means, one per line.');
  expect(notForJev(about(''))).toMatchObject({ field: 'question' });
  expect(notForJev(about('Is it?', { name: '' }))).toMatchObject({ field: 'name' });
  expect(notForJev(about('Is it?', { choices: ['Yes', 'No'] }))?.field).toBe('choices');
});
