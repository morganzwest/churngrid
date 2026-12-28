/** What stands where the name or the ID of an erased record was, in what people have written. */
export const ERASED = '[erased]';

/**
 * Takes names and IDs out of a text that somebody wrote. Only whole words: "Ash" is not taken out of "Ashford". A number
 * of one to three digits says too little to be an ID in a sentence, so it stays unless it is all there is.
 */
export function without(text: string, words: string[]): string {
  const some = words
    .map((w) => w.trim())
    .filter((w) => w.length > 0 && (!/^\d{1,3}$/.test(w) || w === text.trim()))
    // The longest first, so that nothing is left of "Harbour IT Support" once "Harbour" is out
    .sort((a, b) => b.length - a.length);
  if (some.length === 0) return text;
  const any = some.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|');
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})(?![\\p{L}\\p{N}])`, 'giu'), ERASED);
}

interface Fix {
  was: string;
  becomes: string;
  suggested?: string | null | undefined;
}
export const placeOf = (table: string, column: string) => JSON.stringify([table, column]);
/**
 * Spellings that a recipe puts right, without those of the record (FR-55). Only in the columns that say who it is: a
 * sector that is called like a client is not about that client. Undefined when none is about it.
 */
export function withoutSpellings<T>(body: T, words: string[], identifying: Set<string>): T | undefined {
  const gone = new Set(words.map((w) => w.trim().toLowerCase()));
  const about = ({ was, becomes, suggested }: Fix) =>
    [was, becomes, suggested].some((v) => v && gone.has(v.trim().toLowerCase()));
  const { steps } = body as { steps: { table: string; column?: string; fix?: Fix[] }[] };
  const its = steps.map((s) => (identifying.has(placeOf(s.table, s.column ?? '')) ? (s.fix ?? []).filter(about) : []));
  if (its.every((fixes) => fixes.length === 0)) return;
  return {
    ...body,
    steps: steps.map((s, i) => (s.fix ? { ...s, fix: s.fix.filter((f) => !its[i]?.includes(f)) } : s)),
  };
}
