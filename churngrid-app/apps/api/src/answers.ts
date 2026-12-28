import { type ProblemKind, problem } from '@churngrid/contract';
import type { Context } from 'hono';

/** Every refusal has the same shape (RFC 9457), whoever asked. */
export function refuse(c: Context, kind: ProblemKind, detail: string, errors?: { field: string; message: string }[]) {
  const body = problem(kind, detail, errors);
  return c.body(JSON.stringify(body), body.status as 400, { 'content-type': 'application/problem+json' });
}

export const tooLarge = () =>
  new Response(
    JSON.stringify({ ...problem('the-form-has-problems', 'This is too much to send at once.'), status: 413 }),
    { status: 413, headers: { 'content-type': 'application/problem+json' } },
  );

/**
 * Which address a request came from. The front door works it out and writes that one address (`infra/Caddyfile`). If
 * something else stood in its place and only added to a list, the last one is what it saw, and the rest is only claimed.
 */
export function addressOf(c: Context): string | null {
  const address = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() || null;
  return address && address.length <= 60 ? address : null;
}

export const waiting = (seconds: number) => `Wait ${seconds === 1 ? 'a second' : `${seconds} seconds`} and try again.`;
const MINUTE = 60_000;
/** More than any real minute needs. Beyond it a new one is not counted, so that nobody can fill the memory. */
const MOST_COUNTED = 100_000;
const untilNext = () => Math.ceil((MINUTE - (Date.now() % MINUTE)) / 1000);
/** Lets each through so many times in a minute. In memory, so each process of the API counts by itself. */
export class PerMinute {
  readonly #most: number;
  #minute = 0;
  #count = new Map<string, number>();
  constructor(most: number) {
    this.#most = most;
  }
  /** Counts one more. If that is too many, it gives the seconds to wait. */
  over(who: string): number | undefined {
    const count = this.#now();
    if (count.size >= MOST_COUNTED && !count.has(who)) return undefined;
    count.set(who, (count.get(who) ?? 0) + 1);
    return (count.get(who) ?? 0) > this.#most ? untilNext() : undefined;
  }
  /** The seconds to wait if there have been too many, without counting. */
  wait(who: string): number | undefined {
    return (this.#now().get(who) ?? 0) >= this.#most ? untilNext() : undefined;
  }
  /** What was counted in an earlier minute is forgotten. */
  #now() {
    const minute = Math.floor(Date.now() / MINUTE);
    if (minute !== this.#minute) {
      this.#minute = minute;
      this.#count = new Map();
    }
    return this.#count;
  }
}
