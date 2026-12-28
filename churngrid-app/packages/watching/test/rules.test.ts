import type { DriftResult, Fault } from '@churngrid/contract';
import { expect, it } from 'vitest';
import { checkedRules, runsFor, seldomCopied, worthTraining } from '../src/rules.ts';

const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);

it('sends the run that each contact followed, and each of them once', () => {
  const runs = [1, 10, 10, 60].map((n, id) => ({ id, day: day(n) }));
  const ids = (...contacts: number[]) => runsFor(runs, contacts.map(day)).map((r) => r.id);
  expect(ids()).toEqual([]);
  // The last of two on one day. One from before the first run has none
  expect(ids(12, 12, 10, 0, 5)).toEqual([0, 2]);
  // Forty-five days are recent enough, and one more is not
  expect(ids(55)).toEqual([2]);
  expect(ids(56)).toEqual([]);
  const daily = Array.from({ length: 900 }, (_, n) => ({ day: day(n) }));
  const some = runsFor(
    daily,
    daily.map((r) => r.day),
  );
  expect(new Set(some).size).toBe(400);
  expect([some[0], some.at(-1)]).toEqual([daily[0], daily.at(-1)]);
});

it('says why a new version is worth training', () => {
  const policy = { auto: true, drift_at: 0.25, every_days: 90 };
  const fact = (label: string, change: number, state: DriftResult['facts'][number]['state']) => ({
    fact: label,
    label,
    change,
    state,
  });
  const drift = {
    records: 100,
    facts: [fact('Fee', 0.9, 'steady'), fact('Calls', 0.25, 'changed'), fact('Plan', 0.2, 'shifting')],
  };
  expect(worthTraining(policy, 89, null)).toBeNull();
  expect(worthTraining(policy, 90, null)).toEqual({ facts: [], age: 90 });
  // Clients get older each month, and training again at once would not change that
  expect(worthTraining(policy, 29, drift)).toBeNull();
  expect(worthTraining(policy, 30, drift)).toEqual({ facts: ['Calls'], age: null });
  // A lower rule catches a smaller change, and still not what luck could do
  expect(worthTraining({ ...policy, drift_at: 0.1 }, 30, drift)?.facts).toEqual(['Calls', 'Plan']);
  expect(worthTraining({ ...policy, drift_at: 1 }, 30, drift)).toBeNull();
});

it('says beside each field what is wrong with the rules', () => {
  const wrong = (drift_at: number | null, every_days: number | null) => {
    try {
      return checkedRules({ auto: true, drift_at, every_days });
    } catch (e) {
      return (e as Fault).errors.map((x) => x.field);
    }
  };
  expect(wrong(0.1, 7)).toEqual({ auto: true, drift_at: 0.1, every_days: 7 });
  expect(wrong(1, 730)).toEqual({ auto: true, drift_at: 1, every_days: 730 });
  expect(wrong(null, null)).toEqual(['drift_at', 'every_days']);
  expect(wrong(0.09, 7.5)).toEqual(['drift_at', 'every_days']);
  expect(wrong(2, 731)).toEqual(['drift_at', 'every_days']);
});

it('knows copies that come less than once a week', () => {
  const months = [0, 30, 60, 91].map(day);
  expect(seldomCopied('week', months)).toBe(false);
  expect(seldomCopied('hand', months)).toBe(true);
  // One holiday does not make a weekly habit a rare one
  expect(seldomCopied('hand', [0, 7, 14, 42, 49].map(day))).toBe(false);
  // Several on one day are one
  expect(seldomCopied('hand', [0, 0, 0, 30].map(day))).toBe(true);
  expect(seldomCopied('hand', [day(0)])).toBe(true);
});
