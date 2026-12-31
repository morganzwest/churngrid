import type { tidyId } from '@churngrid/sources';

/** Where an ID can still be. Whoever is in one of the first is a record; the others also have what somebody only tried. */
const RECORDS = ['copies', 'runs', 'waiting', 'sent', 'learned', 'reports'] as const;
export type Where = (typeof RECORDS)[number] | 'single' | 'batches' | 'actions' | 'hubspot';
/** Days, such as 2026-12-31. */
export interface Place {
  where: Where;
  from: string;
  to: string;
}
/** One way to write an ID, with what is known about whoever has it. */
export interface Like {
  id: string;
  name: string | null;
  places: Place[];
}
/** With what somebody said about it: the same record, or somebody else. Null until they do (FR-175). */
export type Said = Like & { same: boolean | null };

/** Puts together what was found in one place after the other. The first name that is known stays. */
export class Likes {
  readonly #all = new Map<string, Like>();
  readonly #fits: (id: string) => boolean;
  constructor(record: string, tidy: typeof tidyId) {
    this.#fits = (id) => id === record || tidy(id) === tidy(record);
  }
  add(where: Where, id: string, from: string, to: string, name: string | null = null): void {
    if (!this.#fits(id)) return;
    const one = this.#all.get(id) ?? { id, name: null, places: [] };
    this.#all.set(id, one);
    one.name ??= name;
    const place = one.places.find((p) => p.where === where);
    if (!place) one.places.push({ where, from, to });
    else {
      if (from < place.from) place.from = from;
      if (to > place.to) place.to = to;
    }
  }
  /** The first ones have been here for the longest. */
  all(): Like[] {
    const since = ({ places }: Like) => places.map((p) => p.from).sort()[0] ?? '';
    return [...this.#all.values()].sort((a, b) => since(a).localeCompare(since(b)) || a.id.localeCompare(b.id));
  }
}

/**
 * What was said before stays, also about one that is nowhere any more, because an erasure that begins again finds less.
 * Whatever nobody has said anything about is left for a person.
 */
export function saidOf(record: string, seen: Like[], before: Said[] | null): Said[] {
  const said = new Map((before ?? []).map((s) => [s.id, s]));
  const now = seen.map((s) => ({ ...s, ...said.get(s.id), same: s.id === record || (said.get(s.id)?.same ?? null) }));
  return [...now, ...[...said.values()].filter((s) => s.same !== null && !seen.some(({ id }) => id === s.id))];
}
/** With what somebody says now. What they said earlier about others stays, because nobody is asked about those again. */
export const answered = (said: Said[], record: string | null, now: { same: string[]; other: string[] }): Said[] =>
  said.map((s) => {
    const [same, other] = [now.same.includes(s.id), now.other.includes(s.id)];
    // Both at once is no answer
    return { ...s, same: s.id === record || (same && other ? null : same || (other ? false : s.same)) };
  });
export const undecided = (said: Said[]) => said.filter((s) => s.same === null);
/** The IDs that mean the record, that one first, and those of somebody else. */
export function chosen(record: string, said: Said[]): { same: string[]; others: string[]; joined: boolean } {
  const of = (same: boolean) => said.filter((s) => s.same === same);
  const isRecord = ({ places }: Like) => places.some((p) => RECORDS.some((r) => r === p.where));
  return {
    same: [...new Set([record, ...of(true).map((s) => s.id)])],
    others: of(false).map((s) => s.id),
    // Rows of other tables are about whoever is a record, and not about an ID that somebody only typed once
    joined: of(true).some(isRecord) || !of(false).some(isRecord),
  };
}
