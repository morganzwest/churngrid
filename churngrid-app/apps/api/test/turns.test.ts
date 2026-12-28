import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Turns } from '../src/turns.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const go = (turn: (() => void) | number) => {
  if (typeof turn === 'number') throw new Error(`Refused for ${turn} seconds`);
  return turn;
};

it('lets one go on when another is done, in the order they came, and refuses more than may wait', async () => {
  const turns = new Turns({ atOnce: 1, waiting: 2, perMinute: 100 });
  const done = go(await turns.take('a'));
  const order: number[] = [];
  const waiting = [1, 2].map(async (n) => {
    const turn = go(await turns.take('a'));
    order.push(n);
    return turn;
  });
  expect(await turns.take('a')).toBe(1);
  // Another organisation is not kept waiting
  go(await turns.take('b'))();
  expect(order).toEqual([]);
  done();
  const first = await waiting[0];
  expect(order).toEqual([1]);
  first?.();
  (await waiting[1])?.();
  go(await turns.take('a'))();
});
it('says how long to wait after too many in one minute', async () => {
  const turns = new Turns({ atOnce: 5, waiting: 5, perMinute: 2 });
  go(await turns.take('a'))();
  vi.advanceTimersByTime(20_000);
  go(await turns.take('a'))();
  expect(await turns.take('a')).toBe(40);
  vi.advanceTimersByTime(40_000);
  go(await turns.take('a'))();
});
