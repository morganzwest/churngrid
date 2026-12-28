/** Systems write the year 1 or 9999 where they know no day. */
export const isReal = (day: string) => day >= '1900' && day < '9000';
/** Whether a contract can be counted from it. Some have 99999 months for "no end". */
export const counts = (start: string, term: number) => term >= 1 && term <= 1200 && isReal(start);

/** So many months after a day. A month without that day ends on its last. */
export function monthsOn(start: string, months: number): string {
  const [year = 0, month = 0, day = 0] = start.split('-').map(Number);
  const last = new Date(Date.UTC(year, month + months, 0));
  last.setUTCDate(Math.min(day, last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}
/** The first end of a contract from today on. */
export function renewal(start: string, term: number, today: string): string | null {
  if (!counts(start, term)) return null;
  const [year = 0, month = 0] = start.split('-').map(Number);
  const [nowYear = 0, nowMonth = 0] = today.split('-').map(Number);
  const gone = (nowYear - year) * 12 + nowMonth - month;
  for (let times = Math.max(1, Math.floor(gone / term)); times < 2400; times++) {
    const found = monthsOn(start, times * term);
    if (found >= today) return found;
  }
  return null;
}
