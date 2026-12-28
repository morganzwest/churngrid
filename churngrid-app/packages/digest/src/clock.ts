import { DAYS, type DigestSettings } from '@churngrid/contract';

const ZONE = 'Europe/London';
const HOUR = 3_600_000;
/** From any hour that can be chosen, this ends after the last hour of that day and before the first of the next one. */
const SAME_DAY = 12 * HOUR;
const date = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, dateStyle: 'short' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' });

/**
 * The next time that it is this day and hour in the United Kingdom, whatever the clocks do before then. Never on the
 * day of the `last` one, or a change of the hour would send everybody a second.
 */
export function nextSend({ day, time }: Pick<DigestSettings, 'day' | 'time'>, now: Date, last?: Date): Date {
  const after = new Date(Math.max(now.getTime(), last ? last.getTime() + SAME_DAY : 0));
  const today = Date.parse(`${date.format(after)}T${time}:00Z`);
  for (let days = 0; days <= 7; days++) {
    const at = new Date(today + days * 24 * HOUR);
    if (DAYS[(at.getUTCDay() + 6) % 7] !== day) continue;
    // In summer it is that time an hour before it is in UTC
    const found = clock.format(at) === time ? at : new Date(at.getTime() - HOUR);
    if (found > after) return found;
  }
  throw new Error('A week without that day');
}
