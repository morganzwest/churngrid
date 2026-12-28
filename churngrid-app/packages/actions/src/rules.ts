const plain = (name: string) => name.normalize('NFKC').trim().replaceAll(/\s+/g, ' ').toLocaleLowerCase('en-GB');

/**
 * The person in the organisation whom the data names as account manager. When two people have the same name nobody can
 * tell which of them is meant, so it is neither.
 */
export function ownerFor(manager: string | null, people: { id: string; name: string }[]): string | null {
  if (!manager || !plain(manager)) return null;
  const same = people.filter((p) => plain(p.name) === plain(manager));
  return same.length === 1 && same[0] ? same[0].id : null;
}
