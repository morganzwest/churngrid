/** Two letters that begin a number, such as SC for Scotland and OC for a partnership, by the register's own list. */
const LETTERS = new Set(
  'AC CE CS FC FE GE GS IC IP LP NC NF NI NL NO NP NR NV NZ OC OE PC RC RS SA SC SE SF SG SI SL SO SP SR SZ ZC'.split(
    ' ',
  ),
);

/**
 * A company number as the register writes it, or null for anything else. Only what this gives is ever sent. Tables often
 * lose the zeros in front, or write 1234567.0. With fewer than five digits it is more likely to be something else, and so
 * is one with anything between its digits, such as a date, a sort code or a telephone number.
 */
export function companyNumber(written: string): string | null {
  const text = written
    .trim()
    .toUpperCase()
    .replace(/^(\d+)\.0+$/, '$1')
    .replace(/^([A-Z]+)[\s.-]+/, '$1');
  if (/^\d{5,8}$/.test(text)) return text.padStart(8, '0');
  const [, letters = '', digits = ''] = /^([A-Z]{2})(\d{3,6})$/.exec(text) ?? [];
  if (LETTERS.has(letters)) return letters + digits.padStart(6, '0');
  return /^(R\d{7}|(IP|NP|RS|SP)\d{5}R)$/.test(text) ? text : null;
}
