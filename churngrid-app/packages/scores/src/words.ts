import type { Bands, Fact, Value } from '@churngrid/contract';
import type { ShortReason, schema } from '@churngrid/db';

/** Chance times amount: over the contract, or over so many months when nothing says how long it is (section 9.1). */
export function valueAtRisk(chance: number, money: number | null, term: number | null, months: number): number | null {
  if (money === null) return null;
  const value = chance * Math.max(0, money) * (term !== null && term > 0 ? term : months);
  return Number.isFinite(value) ? value : null;
}
export type Band = 'high' | 'medium' | 'low';
export const bandOf = (chance: number, { high, medium }: Bands): Band =>
  chance >= high ? 'high' : chance >= medium ? 'medium' : 'low';

/** A fact with its value for one record and how far it pushed the chance, in points out of 100. */
export interface Reason {
  fact: string;
  label: string;
  kind: Fact['kind'];
  unit: Fact['unit'];
  value: Value;
  points: number;
}
export function reason(facts: Fact[], [at, value, points]: ShortReason): Reason {
  const fact = facts[at];
  if (!fact) throw new Error('A reason without its fact');
  return { fact: fact.key, label: fact.label, kind: fact.kind, unit: fact.unit, value, points };
}
/** All reasons in a row of the file of a run, the strongest push first. */
export function reasonsIn(facts: Pick<Fact, 'kind'>[], row: Record<string, Value>): ShortReason[] {
  return facts
    .map(({ kind }, i): ShortReason => {
      const value = row[`value_${i}`] ?? null;
      return [i, kind === 'yes_no' && value !== null ? value === 1 : value, Number(row[`points_${i}`])];
    })
    .sort((a, b) => Math.abs(b[2]) - Math.abs(a[2]));
}
/** The strongest two that raised it and the strongest two that lowered it, the strongest push of all first. */
export function shortReasons(all: ShortReason[]): ShortReason[] {
  const some = [...all.filter((r) => r[2] > 0).slice(0, 2), ...all.filter((r) => r[2] < 0).slice(0, 2)];
  return some
    .sort((a, b) => Math.abs(b[2]) - Math.abs(a[2]))
    .map(([at, value, points]) => [at, typeof value === 'string' ? cut(value, 120) : value, points]);
}
/** Nothing says how long a text in somebody's data may be, or what is in it. Half a character cannot be kept. */
export const cut = (text: string, most: number): string =>
  text
    .slice(0, most)
    .replace(/\p{Surrogate}/gu, ' ')
    .replaceAll('\0', ' ');

/** Something that begins like a formula would be run by a spreadsheet, also when its sign is a wide one (SEC-24). */
export const cell = (value: string) => {
  const safe = /^[=+\-@\t\r\n＝＋－＠]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
/** For a spreadsheet. */
export const inWords = (reasons: Reason[]): string =>
  reasons
    .map((r) => `${r.label}: ${r.value ?? 'unknown'} (${r.points > 0 ? '+' : ''}${r.points.toFixed(1)})`)
    .join('; ');

export const plain = ({ fact, label, value, points }: Reason) => ({ fact, label, value, points: rounded(points, 2) });
export const rounded = (n: number, places: number) => Number(n.toFixed(places));
export const money = (value: number | null) =>
  value === null ? {} : { value_at_risk: { amount: Math.round(value), currency: 'GBP' as const } };

export const WHY: Record<(typeof schema.WHY)[number], string> = {
  live: 'A version going live',
  sync: 'A sync',
  schedule: 'The daily run',
  hand: 'By hand',
};
