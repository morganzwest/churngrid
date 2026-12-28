const ZONE = 'Europe/London';
/** How long before the end of a month a run may be to stand for it. */
const NEAR = 45;
/** Months that somebody can choose from. */
const BACK = 12;
/** On this day of the month, from this hour, the report about the month before is made. Scoring everyone is over then. */
const [DAY, HOUR] = [2, 8];
/** By this day of the month even data that is copied once a week has been copied. */
const PATIENCE = 10;

const addDays = (day: string, many: number) => new Date(Date.parse(day) + many * 86_400_000).toISOString().slice(0, 10);
/** The month so many months before or after this one, as `2026-11`. */
export function monthsFrom(month: string, many: number): string {
  const at = new Date(`${month}-01`);
  at.setUTCMonth(at.getUTCMonth() + many);
  return at.toISOString().slice(0, 7);
}
export const firstOf = (month: string) => `${month}-01`;
export const lastOf = (month: string) => addDays(firstOf(monthsFrom(month, 1)), -1);

/** The newest of these runs that can stand for the end of this month. */
export function runFor<T extends { day: string }>(runs: T[], month: string): T | undefined {
  const end = lastOf(month);
  return runs
    .filter((r) => r.day <= end && r.day >= addDays(end, -NEAR))
    .reduce<T | undefined>((best, r) => (best && best.day >= r.day ? best : r), undefined);
}
/** The finished months of the last year that a report can be made about, newest first. */
export const monthsWith = (runs: { day: string }[], today: string): string[] =>
  Array.from({ length: BACK }, (_, i) => monthsFrom(today.slice(0, 7), -1 - i)).filter((m) => runFor(runs, m));

/** The newest month whose report is due by now. */
export function dueMonth(now: Date): string {
  const here = now.toLocaleString('sv-SE', { timeZone: ZONE });
  const due = here.slice(8, 13) >= `${String(DAY).padStart(2, '0')} ${String(HOUR).padStart(2, '0')}`;
  return monthsFrom(here.slice(0, 7), due ? -1 : -2);
}
/**
 * Whether to begin with the report about a month. Its data has to be from after the last day, and not every source is copied
 * every day. After some days it is begun all the same, and then it says what is missing.
 */
export const isReady = (month: string, copied: string | null, today: string): boolean =>
  (copied !== null && copied > lastOf(month)) || today >= addDays(lastOf(month), PATIENCE);
/** The day on which the next one is made by itself, after the one about `done`. */
export const nextDay = (done: string) => `${monthsFrom(done, 2)}-${String(DAY).padStart(2, '0')}`;
/** Whether so many days after this one had passed by the end of a month. */
export const passed = (day: string, days: number, end: string) => addDays(day, days) <= end;
