/** What to keep, and what to go back to. Only decisions, so that each can be tested by itself. */

/** A moment to go back to: the database and every file were copied up to there. */
export interface Point {
  at: Date;
  /** The part of the database's log that ends with it, such as `0000000100000000000000A3`. */
  segment: string;
  /** How large the database was, to know whether there is room for it. */
  bytes: number;
}
/** A copy of the whole database. The log since then leads from it to any later point. */
export interface Base {
  /** When it was finished. */
  at: Date;
  /** The first part of the log that it needs, and the one that was being written when it was finished. */
  segment: string;
  end: string;
}
/**
 * The log goes on in a new line each time a database is restored, because what it did after the moment that it went back
 * to no longer counts. `until` is the place where a line was left for the next.
 */
export interface Line {
  line: number;
  until: number;
}
/** What the folder holds of the log. `lines` says for a line which ones it came from, the oldest first. */
export interface Log {
  segments: Set<string>;
  lines: Map<number, Line[]>;
}

/** What the database calls a point. */
export const nameOf = (at: Date) => `churngrid ${at.toISOString()}`;

const DAY = 86_400_000;
export const lineOf = (segment: string) => Number.parseInt(segment.slice(0, 8), 16);
/** Without the line. There are 256 parts of 16 MB in each file of the log. */
const placeOf = (segment: string) =>
  Number.parseInt(segment.slice(8, 16), 16) * 256 + Number.parseInt(segment.slice(16), 16);
const segmentOf = (line: number, place: number) =>
  [line, Math.floor(place / 256), place % 256].map((n) => n.toString(16).toUpperCase().padStart(8, '0')).join('');
export const isSegment = (name: string) => /^[0-9A-F]{24}$/.test(name);

/** Reads the short file that PostgreSQL writes when a restored database goes on in a new line. */
export const linesOf = (text: string): Line[] =>
  [...text.matchAll(/^(\d+)\s+([0-9A-F]+)\/([0-9A-F]+)\s/gim)].map(([, line, high = '', low = '']) => ({
    line: Number(line),
    until: Number.parseInt(high, 16) * 256 + Math.floor(Number.parseInt(low, 16) / 2 ** 24),
  }));

/** Whether the log leads from this copy to the end of this part, with nothing missing on the way. */
export function leads(base: Base, segment: string, log: Log): boolean {
  const line = lineOf(segment);
  // A copy of the same line needs no other
  const before = line === lineOf(base.segment) ? [] : log.lines.get(line);
  if (!before) return false;
  const all = [...before, { line, until: Number.POSITIVE_INFINITY }];
  const way = all.slice(all.findIndex((l) => l.line === lineOf(base.segment)));
  const [first] = way;
  // One that was finished after the database went back belongs to what no longer counts
  if (first?.line !== lineOf(base.segment) || placeOf(base.end) >= first.until) return false;
  const last = placeOf(segment);
  if (placeOf(base.end) > last) return false;
  let place = placeOf(base.segment);
  for (const { line, until } of way)
    for (; place <= last && place < until; place++) if (!log.segments.has(segmentOf(line, place))) return false;
  return place > last;
}

const newestFirst = (a: { at: Date }, b: { at: Date }) => b.at.getTime() - a.at.getTime();
/** The copy to begin from to get to this point. */
export const from = (point: Pick<Point, 'at' | 'segment'>, bases: Base[], log: Log): Base | undefined =>
  bases.sort(newestFirst).find((base) => base.at <= point.at && leads(base, point.segment, log));

/** The newest point that something leads to, or the newest before `until`. */
export function choose(points: Point[], bases: Base[], log: Log, until?: Date): { point: Point; base: Base } {
  for (const point of points.filter((p) => !until || p.at <= until).sort(newestFirst)) {
    const base = from(point, bases, log);
    if (base) return { point, base };
  }
  const first = bases.sort(newestFirst).at(-1);
  throw new Error(
    first
      ? `Nothing here leads to that moment. The first full backup is from ${first.at.toISOString()}.`
      : 'There is no backup of the database here. Check that CHURNGRID_BACKUP_FOLDER is the right folder and that its disk is connected.',
  );
}

/**
 * What is older than an installation keeps its backups. That counts from the newest copies as well, so that a wrong clock
 * or a long break does not empty the folder: the ones from before stay until there are two new ones, a day apart.
 */
export function expired(bases: Base[], segments: string[], days: number, now: Date) {
  const times = bases.map((b) => b.at.getTime()).sort((a, b) => b - a);
  const [newest = 0, second = newest] = times;
  const before = new Date(Math.min(now.getTime(), second + 2 * DAY) - days * DAY);
  const old = bases.filter((b) => b.at < before && b.at.getTime() !== newest);
  // A restored database counts on from an earlier place, so the lowest that any copy needs is what counts
  const needed = Math.min(...bases.filter((b) => !old.includes(b)).map((b) => placeOf(b.segment)));
  return { before, bases: old, segments: bases.length ? segments.filter((s) => placeOf(s) < needed) : [] };
}
