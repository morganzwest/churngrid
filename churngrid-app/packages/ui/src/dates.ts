/** Days without times, as `2026-12-26`. All in UTC, so that no time zone can move one. */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function make(year: number, month: number, day: number): string | undefined {
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real && year >= 1900 && year <= 2200 ? date.toISOString().slice(0, 10) : undefined;
}

/** Reads what a person typed, day first. Undefined when it is not a real day. */
export function readDay(text: string): string | undefined {
  const t = text.trim();
  const iso = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return make(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const year = (y = '') => (y.length === 2 ? 2000 + Number(y) : Number(y));
  const numbers = t.match(/^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{2}|\d{4})$/);
  if (numbers) return make(year(numbers[3]), Number(numbers[2]), Number(numbers[1]));
  const named = t.match(/^(\d{1,2})(?:st|nd|rd|th)?[ -]([a-z]{3,9})\.?,?[ -](\d{2}|\d{4})$/i);
  const month = named ? MONTHS.indexOf((named[2] ?? '').slice(0, 3).toLowerCase()) : -1;
  return named && month >= 0 ? make(year(named[3]), month + 1, Number(named[1])) : undefined;
}

const at = (day: string) => new Date(`${day}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);
export const writeDay = (day: string) => at(day).toLocaleDateString('en-GB', { timeZone: 'UTC' });
export const longDay = (day: string) =>
  at(day).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
export const monthName = (day: string) =>
  at(day).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** Today where the person is. */
export const today = () => {
  const now = new Date();
  return iso(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
};

export function addDays(day: string, count: number): string {
  const date = at(day);
  date.setUTCDate(date.getUTCDate() + count);
  return iso(date);
}
/** The same day of another month, or that month's last day if it is shorter. */
export function addMonths(day: string, count: number): string {
  const date = at(day);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, Math.min(date.getUTCDate(), last))));
}
/** 0 for Monday to 6 for Sunday. */
export const weekday = (day: string) => (at(day).getUTCDay() + 6) % 7;

/** The weeks of a month, Monday first. Null where the week belongs to another month. */
export function weeksOf(day: string): (string | null)[][] {
  const first = `${day.slice(0, 8)}01`;
  const length = Number(addDays(addMonths(first, 1), -1).slice(8));
  const lead = weekday(first);
  return Array.from({ length: Math.ceil((lead + length) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, column) => {
      const number = week * 7 + column - lead;
      return number < 0 || number >= length ? null : addDays(first, number);
    }),
  );
}
