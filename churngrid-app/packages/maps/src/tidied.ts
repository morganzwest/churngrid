import type { Meant, Row } from '@churngrid/contract';

const CARRIES_CASE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])([A-Za-z0-9]{15}|[A-Za-z0-9]{18})$/;
/**
 * An ID without capitals, leading zeros, spaces and punctuation. 1-23 and 12-3 stay different. The reader and the engine
 * do the same, and the examples in `tidy.json` of the contract are for all three (FR-114).
 */
export function tidyId(text: string): string {
  if (text.length > 200 || CARRIES_CASE.test(text)) return text;
  const plain = text.normalize('NFKC').toLowerCase();
  const joined = plain.replace(/[^\p{L}\p{N}]+/gu, (gap, at: number) =>
    /\d/.test(plain[at - 1] ?? '') && /\d/.test(plain[at + gap.length] ?? '') ? '-' : '',
  );
  return joined.replace(/(^|[^0-9])0+(?=[0-9])/g, '$1') || text;
}

/** Whether a row has one of these values, as the reader compares them. `as` is for values that are only known by a hash. */
export const meansOne = (row: Row, meant: Meant[], as = (value: string) => value): boolean =>
  meant.some(({ column, exact, tidy }) => {
    const value = String(row[column] ?? '').trim();
    return value !== '' && (exact.includes(as(value)) || tidy.includes(as(tidyId(value))));
  });
