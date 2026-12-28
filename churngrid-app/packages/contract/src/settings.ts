import { z } from 'zod';
import { DataMap, Recipe } from './recipe.ts';

/** What is kept for a question, each as versions of its own (FR-29, FR-30, FR-53, FR-56). */
export const HORIZONS = [30, 60, 90, 180] as const;
const word = z.string().trim().min(1).max(40);
export const Question = z.strictObject({
  name: z.string().trim().min(1).max(80),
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
