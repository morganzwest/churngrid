import type { Fact, Question, Value } from '@churngrid/contract';
import type { Lookups } from './companies.tsx';
import type { Difference } from './map.ts';
import { number } from './sources.ts';

/** What the API says about a recipe. Times arrive as text. */
export interface RecipePage {
  goal: { id: string; question: Question };
  /** The number of the data map in use. */
  map: number | null;
  version: { number: number; note: string; person: string; at: string; map: number | null } | null;
  draft: { person: string; at: string } | null;
  changed: Difference[];
  steps: RecipeStep[];
  /** The names of the tables, by their ID. */
  tables: Record<string, string>;
  /** The steps are still for an older data map. */
  behind: boolean;
  /** Whether what is said about the steps is about the recipe as it is now. */
  fresh: boolean;
  working: boolean;
  problem: string | null;
  /** Whether Companies House can be asked, and how far that is. */
  companies: Lookups;
}
export interface RecipeStep {
  id: string;
  kind: string;
  group: 'clean' | 'join' | 'derive' | 'outside' | 'jev';
  on: boolean;
  title: string;
  why: string;
  /** The step that joins its table, when that is off. */
  without: string | null;
  /** The column whose values are sent to Companies House. */
  column: string | null;
}
/** One choice of a person: a switch, or what one spelling becomes. Null brings back what was suggested for it. */
export type RecipeChange = { step: string; on: boolean } | { step: string; was: string; becomes: string | null };

const WORDS = { days: 'day', months: 'month', years: 'year', hours: 'hour' };
/** A fact as people write it. A blank is said to be unknown, because that is what the model learns from it (FR-54). */
export function factValue({ kind, unit }: Pick<Fact, 'kind' | 'unit'>, value: Value | undefined): string {
  if (value === null || value === undefined) return 'Unknown';
  if (typeof value === 'boolean' || kind === 'yes_no') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value;
  if (unit === 'money') return `£${value.toLocaleString('en-GB', { maximumFractionDigits: 2 })}`;
  if (unit === 'share') return `${number(Math.round(value * 100))}%`;
  const rounded = Math.round(value * 10) / 10;
  if (unit === 'none' || unit === 'count') return value.toLocaleString('en-GB', { maximumFractionDigits: 2 });
  return `${rounded.toLocaleString('en-GB')} ${WORDS[unit]}${Math.abs(rounded) === 1 ? '' : 's'}`;
}
