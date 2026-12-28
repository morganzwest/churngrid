import { FIRST_NAMES, WORDS_TOO } from './first-names.ts';

/**
 * Masks names, email addresses and telephone numbers before a note leaves (FR-59). It knows the names in the
 * workspace's own tables, common first names, and what follows a title or a greeting. No list knows every name, so one
 * can still slip through, and nobody should be told otherwise.
 */
export function masked(text: string, names: Names): string {
  const plain = text.replace(EMAIL, '[email]').replace(PHONE, (found) => (digits(found) >= 9 ? '[phone]' : found));
  const words = [...plain.matchAll(WORD)].map((m) => ({ text: m[0], at: m.index, end: m.index + m[0].length }));
  const hide = new Set<number>();
  for (const [i, { text }] of words.entries()) {
    if (hide.has(i)) continue;
    const known = longest(words, i, names, plain);
    for (let n = 0; n < known; n++) hide.add(i + n);
    // Behind a first name that is in the tables by itself, there can still be a surname
    if (known > 1) continue;
    const low = bare(text);
    const cue = TITLE.has(low) || (GREETING.has(low) && !between(plain, words, i).includes('.'));
    const person = FIRST_NAMES.has(low) && (!WORDS_TOO.has(low) || (capital(text) && !asWord(plain, words, i)));
    if (person || names.people.has(low)) if (person || capital(text)) hide.add(i);
    // Whoever has a title or a first name often has a surname behind it
    // A title after a greeting begins by itself
    for (let n = i + 1; (cue || person) && n <= i + (cue ? 4 : 2) && surname(plain, words, n); n++) {
      if (TITLE.has(bare(words[n]?.text ?? ''))) break;
      hide.add(n);
    }
  }
  let out = '';
  let done = 0;
  for (const [i, { at, end }] of words.entries()) {
    if (!hide.has(i)) continue;
    const goesOn = hide.has(i - 1) && /^[\s'’&-]*$/.test(plain.slice(initial(words[i - 1]) ? done + 1 : done, at));
    if (!goesOn) out += `${plain.slice(done, at)}[name]`;
    done = end;
  }
  return out + plain.slice(done);
}

/** What the tables of a workspace say themselves: whole names, and the words that people are called. */
export interface Names {
  whole: Set<string>;
  people: Set<string>;
}
export function namesOf(companies: Iterable<string>, people: Iterable<string>): Names {
  const names: Names = { whole: new Set(), people: new Set() };
  const add = (name: string) => {
    const words = [...name.matchAll(WORD)].map((m) => bare(m[0])).filter((word) => word !== 'and');
    while (words.length > 1 && TITLE.has(words[0] ?? '')) words.shift();
    const all = words.length;
    while (words.length > 1 && LEGAL.has(words.at(-1) ?? '')) words.pop();
    // Many leave out “The”, but what is left has to be more than one ordinary word
    if (words.length > 2 && words[0] === 'the') words.shift();
    if (words.length > 0 && words.join('').length > 2) names.whole.add(words.slice(0, LONGEST).join(' '));
    return { words, person: words.length === all && words.length < 4 && FIRST_NAMES.has(words[0] ?? '') };
  };
  const known = (words: string[]) => {
    for (const word of words) if (word.length > 2) names.people.add(word);
  };
  for (const name of companies) {
    const { words, person } = add(name);
    // Some firms have people as their clients
    if (person) known(words);
  }
  for (const name of people) known(add(name).words);
  return names;
}

type Word = { text: string; at: number; end: number };
const EMAIL = /[\p{L}\d._%+'-]{1,64}@[\p{L}\d-]{1,63}(?:\.[\p{L}\d-]{1,63}){1,5}/gu;
/** Any long row of digits. Account and card numbers go the same way. */
const PHONE = /\+?\(?\d(?:[\s().\-\u2010-\u2015/]{0,3}\d){7,24}/g;
/** With accents that are letters of their own, as a Mac writes them. */
const WORD = /[\p{L}\d][\p{L}\p{M}\d]*(?:['’&.-][\p{L}\p{M}\d]+)*/gu;
const LONGEST = 6;
const LEGAL = new Set(['ltd', 'limited', 'plc', 'llp', 'lp', 'inc', 'llc', 'cic', 'co']);
const TITLE = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'professor', 'sir', 'lady', 'rev']);
const GREETING = new Set(['hi', 'hello', 'hey', 'dear', 'thanks', 'regards', 'cheers', 'sincerely', 'attn']);

const PARTICLE = new Set(['van', 'von', 'de', 'der', 'den', 'di', 'da', 'al', 'el', 'bin']);

const digits = (text: string) => text.replace(/\D/g, '').length;
/** In small letters, without the 's of an owner and without accents, which people leave out. */
const bare = (word: string) =>
  word
    .toLowerCase()
    .replace(/['’]s$/, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
const initial = (word: Word | undefined) => word !== undefined && /^\p{Lu}(?:\.\p{Lu})*$/u.test(word.text);
const capital = (word: string) => /^\p{Lu}/u.test(word);
/** What stands between a word and the next. */
const between = (text: string, words: Word[], i: number) => text.slice(words[i]?.end ?? 0, words[i + 1]?.at ?? 0);

/** How many words from here on are a name out of the tables. One that is a single word has to begin like a name. */
function longest(words: Word[], i: number, { whole }: Names, text: string): number {
  let name = '';
  let found = 0;
  for (let n = 0, of = 0; of < LONGEST && n < 2 * LONGEST && i + n < words.length; n++) {
    if (n > 0 && /[^\s,&.()'’-]/.test(between(text, words, i + n - 1))) break;
    const word = bare(words[i + n]?.text ?? '');
    // Some write “&”, which is no word
    if (n > 0 && word === 'and') continue;
    of += 1;
    name += `${n ? ' ' : ''}${word}`;
    if (whole.has(name) && (n > 0 || capital(words[i]?.text ?? ''))) found = n + 1;
  }
  return found;
}
/** Whether the word begins with a capital and goes on from the one before it, and is not only the next sentence. */
function surname(text: string, words: Word[], i: number): boolean {
  const word = words[i];
  if (!word || !(capital(word.text) || PARTICLE.has(word.text))) return false;
  const gap = between(text, words, i - 1);
  return (
    /^[\s'’,-]{0,3}$/.test(gap) ||
    (gap === '. ' && (TITLE.has(bare(words[i - 1]?.text ?? '')) || initial(words[i - 1])))
  );
}
/** "Will you call?" and "May we": at the start of a sentence, before one of these, it is no name. */
const AFTER_A_WORD = new Set('a an the you we they i it he she this that there be not our your my'.split(' '));
function asWord(text: string, words: Word[], i: number): boolean {
  const begins = i === 0 || /[.!?:\n]/.test(between(text, words, i - 1));
  return begins && AFTER_A_WORD.has(bare(words[i + 1]?.text ?? ''));
}
