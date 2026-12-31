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
    one.name ??= name?.slice(0, 200) ?? null;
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
 * What was said before stays, with where it was then, because an erasure that begins again finds less. Whatever nobody has
 * said anything about is left for a person, and counts as being where it is now.
 */
export function saidOf(record: string, seen: Like[], before: Said[] | null): Said[] {
  const said = new Map((before ?? []).map((s) => [s.id, s]));
  const now = seen.map((s) => {
    const { same = null, places = [] } = said.get(s.id) ?? {};
    const then = same === null ? [] : places.filter((p) => !s.places.some(({ where }) => where === p.where));
    return { ...s, places: [...s.places, ...then], same: s.id === record || same };
  });
  return [...now, ...[...said.values()].filter((s) => s.same !== null && !seen.some(({ id }) => id === s.id))];
}
/** A program that went wrong can have written one ID in thousands of ways. Somebody is asked about so many at a time. */
export const MOST_ASKED = 50;
/** Of those that are decided, only a few are shown. */
const MOST_SHOWN = 20;
/** What a page shows, the one that was asked for first, and how many there are of each. */
export function shownOf(record: string | null, said: Said[]) {
  const of = (same: boolean | null) => said.filter((s) => s.same === same && s.id !== record);
  const [mine, same, other, open] = [said.filter((s) => s.id === record), of(true), of(false), of(null)];
  return {
    alike: [...mine, ...same.slice(0, MOST_SHOWN), ...other.slice(0, MOST_SHOWN), ...open.slice(0, MOST_ASKED)],
    ways: { same: mine.length + same.length, other: other.length, open: open.length },
  };
}
export interface Answer {
  same: string[];
  other: string[];
  /** One answer for all that were not shown. */
  rest?: 'same' | 'other' | undefined;
}
/**
 * With what somebody says now, and which of those that were shown to them still have no answer. What they said earlier about
 * others stays, because nobody is asked about those again.
 */
export function answered(before: Said[], record: string | null, now: Answer): { said: Said[]; missing: Said[] } {
  const shown = new Set(shownOf(record, before).alike.map((s) => s.id));
  const [same, other] = [new Set(now.same), new Set(now.other)];
  const rest = now.rest === undefined ? null : now.rest === 'same';
  const said = before.map((s) => {
    if (s.id === record) return { ...s, same: true };
    // Both at once is no answer
    if (same.has(s.id) || other.has(s.id))
      return { ...s, same: same.has(s.id) && other.has(s.id) ? null : same.has(s.id) };
    return { ...s, same: s.same ?? (shown.has(s.id) ? null : rest) };
  });
  return { said, missing: undecided(said).filter((s) => shown.has(s.id)) };
}
export const undecided = (said: Said[]) => said.filter((s) => s.same === null);
/**
 * Those that are only in files, batches and answers to HubSpot, which are gone after a week. Others can send one after the
 * other, and whoever is asked about each would never get to the end. So nobody is asked twice, and those go too.
 */
export const passing = (said: Said[]) =>
  said.filter(({ places }) => places.every((p) => p.where === 'batches' || p.where === 'hubspot'));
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
