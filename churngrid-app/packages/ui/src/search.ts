/** The one rule for when a dropdown gets a search box: with more options than this (FR-163). */
export const SEARCH_FROM = 5;
/** More than this are never drawn at once. The list says how many are left out. */
export const SHOW_MOST = 100;

export interface Option {
  value: string;
  label: string;
  /** Shown smaller beside the label, such as an ID. It can be searched too. */
  note?: string;
}

/** Without capitals or accents, so that "zoe" finds "Zoë". */
export const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
const words = (query: string) => plain(query).split(/\s+/).filter(Boolean);

/** Every word typed has to be somewhere in the option, in any order. */
export function matching<T extends Option>(options: readonly T[], query: string): readonly T[] {
  const all = words(query);
  if (all.length === 0) return options;
  return options.filter((o) => {
    const text = plain(`${o.label} ${o.note ?? ''} ${o.value}`);
    return all.every((word) => text.includes(word));
  });
}

/** The part of a label that matches the first word, for underlining. */
export function marked(label: string, query: string): [before: string, match: string, after: string] {
  const word = words(query)[0];
  const text = plain(label);
  // An accent that changed the length would put the mark in the wrong place
  const at = word && text.length === label.length ? text.indexOf(word) : -1;
  if (!word || at < 0) return [label, '', ''];
  return [label.slice(0, at), label.slice(at, at + word.length), label.slice(at + word.length)];
}
