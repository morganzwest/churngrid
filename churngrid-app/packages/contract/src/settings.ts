import { z } from 'zod';
import { DataMap, Recipe } from './recipe.ts';

/** What is kept for a question, each as versions of its own (FR-29, FR-30, FR-53, FR-56). */
export const HORIZONS = [30, 60, 90, 180] as const;
/** They are read in the middle of sentences, in emails and in other systems, so nothing hidden is in them. */
const words = (most: number) =>
  z
    .string()
    .trim()
    .normalize('NFC')
    .min(1)
    .max(most)
    .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]*$/u);
const word = words(40);
export const Question = z.strictObject({
  name: words(80),
  // What one and several records are called
  noun: word,
  nouns: word,
  // Such as "leave", "left" and "stayed"
  will: word,
  past: word,
  stay: word,
  horizon: z.union(HORIZONS.map((d) => z.literal(d))),
  // How many months a record is worth when no contract length is mapped
  value_months: z.int().min(1).max(120),
});
export type Question = z.infer<typeof Question>;
/** Each of them is scored once a day, whether or not anybody looks at it. */
export const MOST_QUESTIONS = 20;
/** Questions to begin with (FR-29). Every word can be changed. The first is what a new workspace asks. */
export const PURPOSES = {
  leave: {
    about: 'Contracts and subscriptions',
    question: {
      name: 'Clients who may leave',
      noun: 'client',
      nouns: 'clients',
      will: 'leave',
      past: 'left',
      stay: 'stayed',
      horizon: 90,
      value_months: 12,
    },
  },
  late: {
    about: 'Invoices and credit',
    question: {
      name: 'Accounts that may pay late',
      noun: 'account',
      nouns: 'accounts',
      will: 'pay late',
      past: 'paid late',
      stay: 'paid on time',
      horizon: 30,
      value_months: 1,
    },
  },
  lost: {
    about: 'A sales pipeline',
    question: {
      name: 'Deals that may be lost',
      noun: 'deal',
      nouns: 'deals',
      will: 'be lost',
      past: 'were lost',
      stay: 'were won',
      horizon: 60,
      value_months: 1,
    },
  },
  own: {
    about: 'Any yes or no outcome',
    question: {
      name: 'Records that may say yes',
      noun: 'record',
      nouns: 'records',
      will: 'say yes',
      past: 'said yes',
      stay: 'said no',
      horizon: 90,
      value_months: 1,
    },
  },
} as const satisfies Record<string, { about: string; question: Question }>;
export type Purpose = keyof typeof PURPOSES;
/** "an account", "a client", "an SME". By how the word begins, with the few that sound otherwise. */
export function aOf(noun: string): string {
  // Letters that are said one by one: an M, a U
  const an = /^\p{Lu}{2}/u.test(noun)
    ? /^[AEFHILMNORSX]/.test(noun)
    : /^(?!(eu|one|once|uni(?!n)|us[aeiu]|ut[ei]))[aeiou]|^(hour|honest|heir)/i.test(noun);
  return `${an ? 'an' : 'a'} ${noun}`;
}
export const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);
/** What happened to one record: "left", or "was lost" where the words of the question say "were lost". */
export const pastOfOne = (past: string): string => past.replace(/^were /, 'was ');
/** The same as a heading or a choice: "Left", "Lost". */
export const pastAlone = (past: string): string => capital(past.replace(/^(were|was) /, ''));
/** Beside scores of a version that nobody could test (FR-183). The same everywhere, and calm: it is untested, not wrong. */
export function untested(versions: number[], { nouns, past }: Pick<Question, 'nouns' | 'past'>): string {
  const [which, its, test] =
    versions.length === 1
      ? [`Version ${versions[0]} is`, 'its', 'test']
      : [`Versions ${new Intl.ListFormat('en-GB').format(versions.map(String))} are`, 'their', 'tests'];
  return `${which} untested: too few ${nouns} that ${past} were in ${its} ${test} to say how good ${its} scores are.`;
}
/** What it asks, in one sentence. */
export const asks = ({ nouns, will, horizon }: Question): string =>
  `Which ${nouns} are likely to ${will} in the next ${horizon} days?`;

/** The steps of the setup guide (FR-31). A question keeps how many of them are behind it. */
export const SETUP = ['purpose', 'connect', 'map', 'prepare', 'check', 'train', 'result'] as const;
export type SetupStep = (typeof SETUP)[number];

/** What other systems may call a question instead of its ID, such as `clients-who-may-leave`. */
export const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');

const share = z.number().min(0).max(1);
/** From which chance on a record is at high or medium risk. */
export const Bands = z.strictObject({ high: share, medium: share }).refine((b) => b.high > b.medium);
export type Bands = z.infer<typeof Bands>;
/**
 * Where the bands begin for an outcome this common, or null when the first ones fit (FR-30). From 12 in 100 on they would
 * mark nearly everybody.
 */
export function bandsFor(rate: number): Bands | null {
  if (rate < 0.12) return null;
  // In whole percents, because that is how people set them
  const five = (share: number) => Math.round(share * 20) * 5;
  const high = Math.min(90, Math.max(30, five(rate * 1.6)));
  return { high: high / 100, medium: Math.min(high - 5, five(rate)) / 100 };
}

/** When a new version is worth training. */
export const Policy = z.strictObject({
  auto: z.boolean(),
  drift_at: share,
  every_days: z.int().min(1).max(730),
});
export type Policy = z.infer<typeof Policy>;
/**
 * ChurnGrid trains nothing by itself for this many days after the last version, and a change in the data counts only once
 * the live one is as old. Before that a new version would learn from nearly the same data.
 */
export const RESTS = 30;

/** A map as a version keeps it. The names themselves are kept apart, so that one of them can be erased (section 12). */
export const SavedMap = z.strictObject({
  map: DataMap,
  // Of every decision about a name that belongs to this version. Null when there is none
  names: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
});
export type SavedMap = z.infer<typeof SavedMap>;

export const SETTINGS = { question: Question, bands: Bands, policy: Policy, map: SavedMap, recipe: Recipe };
export type SettingKind = keyof typeof SETTINGS;
export type Setting<K extends SettingKind> = z.infer<(typeof SETTINGS)[K]>;
