const DAY = 86_400_000;
/** Enough clients for a version to be clearly better than guessing. For the tests of the console too. */
export const COUNT = 800;
export const CALLS = ['Client Ref', 'Call Date', 'Minutes'];
/** Written in other ways than in the table of clients, so that nobody finds them by their ID as it stands. */
export const calls = (count = COUNT, today = Date.now()) =>
  Array.from({ length: count * 4 }, (_, n) => [
    `c ${1000 + (n % count)}`,
    new Date(today - (1 + ((n * 37) % 700)) * DAY).toISOString().slice(0, 10),
    1 + (n % 30),
  ]);
