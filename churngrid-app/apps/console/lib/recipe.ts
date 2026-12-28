import type { Question } from '@churngrid/contract';
import type { Difference } from './map.ts';
import type { Lookups } from './outside.tsx';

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
  /** The same for Jev. */
  jev: Lookups;
  /** Columns with text that Jev can read. */
  texts: { table: string; column: string; name: string }[];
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
/** What somebody wants to know about every note (FR-58). */
export interface NewQuestion {
  table: string;
  column: string;
  name: string;
  ask: 'yes_no' | 'choice' | 'score';
  question: string;
  choices: string[];
}
/**
 * One choice of a person: a switch, or what one spelling becomes. Null brings back what was suggested for it. Only
 * questions for Jev are added and removed.
 */
export type RecipeChange =
  | { step: string; on: boolean }
  | { step: string; was: string; becomes: string | null }
  | { step: string; remove: true }
  | { add: NewQuestion };
