/** Made-up clients that leave for a reason a model can find. For the tests of the console too. */
export const HEAD = [
  'Client ID',
  'Company Name',
  'Support Plan',
  'Seats',
  'Client Since',
  'Monthly Fee',
  'Leaving Date',
  'Handover Pack',
];
/** The same number for the same words, between 0 and 1. */
function luck(words: string): number {
  let state = 2166136261;
  for (const c of words) state = Math.imul(state ^ c.charCodeAt(0), 16777619);
  state = Math.imul(state ^ (state >>> 15), 2246822507);
  return ((state ^ (state >>> 13)) >>> 0) / 4294967296;
}
const day = (at: number) => new Date(at).toISOString().slice(0, 10);
const MONTH = 30.4 * 86_400_000;
/**
 * Those with no support plan leave far more often, by enough that a version learns it on whatever day the tests run. With `guess` nobody has a reason. The last column is only filled in
 * once somebody has left, which nothing but its values gives away.
 */
export function clients({ count = 260, guess = false, today = Date.now() } = {}): unknown[][] {
  return Array.from({ length: count }, (_, n) => {
    const plan = ['None', 'Basic', 'Full'][Math.floor(luck(`plan ${n}`) * 3)] ?? 'Full';
    const began = today - (6 + luck(`began ${n}`) * 30) * MONTH;
    const chance = guess ? 0.03 : { None: 0.1, Basic: 0.008, Full: 0.004 }[plan];
    let left: number | null = null;
    for (let at = began + MONTH, m = 0; at < today && left === null; at += MONTH, m++)
      if (luck(`month ${n} ${m}`) < (chance ?? 0)) left = at;
    return [
      `C-${1000 + n}`,
      `Client ${n} Ltd`,
      plan,
      3 + Math.floor(luck(`seats ${n}`) * 40),
      day(began),
      100 + Math.floor(luck(`fee ${n}`) * 900),
      left === null ? null : day(left),
      left === null ? null : 'Sent',
    ];
  });
}
