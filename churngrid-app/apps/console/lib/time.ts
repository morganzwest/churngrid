const MINUTE = 60_000;
const many = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'} ago`;
/** "3 hours ago", and the date once it is more than a month. */
export function ago(at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return many(minutes, 'minute');
  if (minutes < 24 * 60) return many(Math.floor(minutes / 60), 'hour');
  if (minutes < 31 * 24 * 60) return many(Math.floor(minutes / 60 / 24), 'day');
  return day(at);
}
/** "26 December 2026 at 17:42", in the time zone of the person who reads it. */
export const moment = (at: string) =>
  `${day(at)} at ${new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
/** The same in the United Kingdom, where the schedules are kept, wherever the reader is. */
export const momentHere = (at: string) =>
  new Date(at).toLocaleString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/London',
  });
/** A date without a time is the same day for every reader. */
export const day = (at: string) =>
  new Date(at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    ...(at.length === 10 ? { timeZone: 'UTC' } : {}),
  });
/** Today in the United Kingdom, where days are counted. A page may be open since yesterday. */
export const todayHere = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/London' });
/** "28 Dec", where the year is clear and there is little room. */
export const shortDay = (at: string) =>
  new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** "June 2026", for a day with no time. */
export const month = (at: string) =>
  new Date(at).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
