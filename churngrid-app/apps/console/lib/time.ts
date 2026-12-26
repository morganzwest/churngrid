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
export const day = (at: string) =>
  new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
