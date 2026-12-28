import type { MailGroup } from '@churngrid/contract';

/** A member of the organisation. */
export interface Person {
  id: string;
  name: string;
  email: string;
  /** What they switched off in Your account. */
  noMail: MailGroup[];
  /** Not suspended. */
  active: boolean;
}
/** What somebody decided about the list of an account manager. Without a person whoever it was has left. */
export interface Choice {
  userId: string | null;
  off: boolean;
}
export const stopped = ({ noMail }: Person): boolean => noMail.includes('digest');
/** Why somebody gets the list of an account manager, or nobody does. */
export type How = 'name' | 'chosen' | 'off' | 'away' | 'several' | 'nobody';
export interface Match {
  person: Person | null;
  how: How;
}

/** One name, however it is written, and no longer than there is room for. */
export const same = (name: string): string =>
  [...name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()].slice(0, 400).join('');

/**
 * Who gets the list of each account manager. `chosen` has what somebody decided, by `same` name. Otherwise it is whoever
 * has the same name, unless two people have it: then somebody has to choose, also when one of the two is suspended.
 */
export function matched(managers: string[], chosen: Map<string, Choice>, members: Person[]): Map<string, Match> {
  const named = new Map<string, Person[]>();
  for (const p of members) named.set(same(p.name), [...(named.get(same(p.name)) ?? []), p]);
  const active = new Map(members.filter((p) => p.active).map((p) => [p.id, p]));
  const one = (manager: string): Match => {
    const choice = chosen.get(same(manager));
    if (choice?.off) return { person: null, how: 'off' };
    if (choice) {
      const person = active.get(choice.userId ?? '') ?? null;
      return { person, how: person ? 'chosen' : 'away' };
    }
    const [person, other] = named.get(same(manager)) ?? [];
    if (!person) return { person: null, how: 'nobody' };
    if (other) return { person: null, how: 'several' };
    return person.active ? { person, how: 'name' } : { person: null, how: 'away' };
  };
  return new Map(managers.map((m) => [m, one(m)]));
}
