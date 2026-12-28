import type { Value } from './engine.ts';
import type { Fact } from './recipe.ts';
import type { Bands } from './settings.ts';

/** Figures as people write them, the same in the console and in an email. */
export const percent = (share: number, digits = 0) =>
  `${(share * 100).toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
export const pounds = (amount: number) =>
  `${amount < 0 ? '-' : ''}£${Math.abs(amount).toLocaleString('en-GB', { maximumFractionDigits: Math.abs(amount) < 10 ? 2 : 0 })}`;
/**
 * "£1.2m", where the exact figure would only be in the way. With `figures` where amounts are near each other, because £1.25m and £1.3m are both "£1.3m".
 */
export const short = (amount: number, figures?: number) =>
  amount < 10_000
    ? pounds(amount)
    : `£${amount
        .toLocaleString('en-GB', {
          notation: 'compact',
          ...(figures ? { maximumSignificantDigits: figures } : { maximumFractionDigits: 1 }),
        })
        .toLowerCase()}`;
/** Never "0%" or "100%", because nobody can be that sure. */
export const sure = (chance: number) => (chance < 0.01 ? 'Under 1%' : chance > 0.99 ? 'Over 99%' : percent(chance));
/**
 * The same beside the bands. Where a band begins at 10%, 9.96% is "9.9%", because "10%, low
 * risk" would look like a mistake.
 */
export function chanceOf(chance: number, { high, medium }: Bands): string {
  const near = [high, medium].some((edge) => chance < edge && percent(chance) === percent(edge));
  return near ? percent(Math.floor(chance * 1000) / 1000, 1) : sure(chance);
}

const UNITS = { days: 'day', months: 'month', years: 'year', hours: 'hour' };
/** A fact as people write it. A blank is said to be unknown, because that is what the model learns from it (FR-54). */
export function factValue({ kind, unit }: Pick<Fact, 'kind' | 'unit'>, value: Value | undefined): string {
  if (value === null || value === undefined) return 'Unknown';
  if (typeof value === 'boolean' || kind === 'yes_no') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value;
  if (unit === 'money') return `£${value.toLocaleString('en-GB', { maximumFractionDigits: 2 })}`;
  if (unit === 'share') return `${Math.round(value * 100).toLocaleString('en-GB')}%`;
  const rounded = Math.round(value * 10) / 10;
  if (unit === 'none' || unit === 'count') return value.toLocaleString('en-GB', { maximumFractionDigits: 2 });
  return `${rounded.toLocaleString('en-GB')} ${UNITS[unit]}${Math.abs(rounded) === 1 ? '' : 's'}`;
}
