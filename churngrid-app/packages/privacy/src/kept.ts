/** How long everything is kept (FR-151). Rules only, so that they can be tested over years. */
export interface Rules {
  singleDays: number;
  runMonths: number;
  copyMonths: number;
  trailMonths: number;
}
export const STANDARD: Rules = { singleDays: 365, runMonths: 24, copyMonths: 24, trailMonths: 84 };
export const LIMITS = {
  singleDays: [30, 1095],
  runMonths: [3, 84],
  copyMonths: [3, 84],
  trailMonths: [12, 120],
} as const satisfies Record<keyof Rules, readonly [number, number]>;
/** After so many days only the last run of each day stays. */
const EVERY_RUN = 30;

export const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000);
/** The same day so many months ago, or the last of that month where it has no such day. */
export function monthsAgo(now: Date, months: number): Date {
  const at = new Date(now);
  const day = at.getUTCDate();
  at.setUTCDate(1);
  at.setUTCMonth(at.getUTCMonth() - months);
  at.setUTCDate(Math.min(day, new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate()));
  return at;
}

/** Runs that are over. The newest of each question stays, or nobody would have a score. */
export function runsToEnd<R extends { goalId: string; day: string; at: Date }>(
  all: R[],
  now: Date,
  { runMonths }: Pick<Rules, 'runMonths'>,
): R[] {
  const newest = all.toSorted((a, b) => b.at.getTime() - a.at.getTime());
  const goals = new Set<string>();
  const days = new Set<string>();
  return newest.filter(({ goalId, day, at }) => {
    const first = !goals.has(goalId);
    const lastOfDay = !days.has(`${goalId} ${day}`);
    goals.add(goalId);
    days.add(`${goalId} ${day}`);
    if (first) return false;
    return at < monthsAgo(now, runMonths) || (!lastOfDay && at < daysAgo(now, EVERY_RUN));
  });
}

interface CopyOf {
  sourceId: string;
  takenAt: Date;
  tables: Record<string, { at: string }>;
}
/** Copies that are over. The newest of each source stays, and so does every one that a live version learned from. */
export function copiesToEnd<C extends CopyOf>(
  all: C[],
  behind: { table: string; copies: { at: string }[] }[],
  now: Date,
  { copyMonths }: Pick<Rules, 'copyMonths'>,
): C[] {
  const before = monthsAgo(now, copyMonths);
  const used = new Set(behind.flatMap(({ table, copies }) => copies.map((c) => `${table} ${c.at}`)));
  const newest = new Map(
    all.toSorted((a, b) => a.takenAt.getTime() - b.takenAt.getTime()).map((c) => [c.sourceId, c] as const),
  );
  return all.filter(
    (copy) =>
      copy.takenAt < before &&
      newest.get(copy.sourceId) !== copy &&
      !Object.entries(copy.tables).some(([table, { at }]) => used.has(`${table} ${at}`)),
  );
}
/** An audit trail loses whole months, so that this happens once a month and not every night (FR-112). */
export function trailBefore(now: Date, { trailMonths }: Pick<Rules, 'trailMonths'>): Date {
  const at = monthsAgo(now, trailMonths);
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}
