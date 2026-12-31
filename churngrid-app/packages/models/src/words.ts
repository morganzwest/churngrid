import { type Check, type LeaveOut, type Method, pastOfOne, type Question } from '@churngrid/contract';

/** One line of "Is the data good enough?". */
export interface CheckLine {
  level: Check['level'];
  title: string;
  text: string;
  /** What would settle it: switching something off, or more data. */
  next: { do: 'leave-out'; what: LeaveOut } | { do: 'add-source' } | null;
}

export const METHODS: Record<Method, string> = {
  boosted_trees: 'Gradient boosted trees',
  random_forest: 'Random forest',
  logistic_regression: 'Logistic regression',
};

const number = (n: number) => n.toLocaleString('en-GB');
/** Never "0%" or "100%" of something that is only nearly so. */
export function percent(share: number): string {
  if (share > 0 && share < 0.01) return 'under 1%';
  if (share < 1 && share > 0.99) return 'over 99%';
  return `${Math.round(share * 100)}%`;
}

/** What the engine found, in the words of the question (FR-64 to FR-68). */
export function inWords(check: Check, q: Question): CheckLine {
  const { level } = check;
  const many = (n: number) => `${number(n)} ${n === 1 ? q.noun : q.nouns}`;
  const that = (n: number, words: string) => `${many(n)} that ${n === 1 ? pastOfOne(words) : words}`;
  const line = (title: string, text: string, next: CheckLine['next'] = null) => ({ level, title, text, next });
  const more = level === 'stop' ? ({ do: 'add-source' } as const) : null;
  switch (check.code) {
    case 'records':
      return line(
        `${many(check.found)} with history`,
        more
          ? `At least ${check.needed} are needed. Add older records or another source.`
          : 'Enough to compare them with each other.',
        more,
      );
    case 'outcomes':
      return line(
        that(check.found, q.past),
        more
          ? `At least ${check.needed} are needed. With fewer, any pattern would mostly be luck.`
          : level === 'warn'
            ? `Enough to train with. Below ${check.needed}, results are marked “Low confidence”.`
            : 'A solid base to learn from.',
        more,
      );
    case 'others':
      return line(
        that(check.found, q.stay),
        `At least ${check.needed} are needed. Without them there is nothing to compare with.`,
        more,
      );
    case 'dated':
      return level === 'ok'
        ? line(
            'Outcomes have a date',
            'With six months of them or more, the test is on the latest ones, after learning from those before.',
          )
        : line(
            'Outcomes have no date',
            `The test is on ${q.nouns} picked at random. With dates it could be on later months, which is more honest.`,
          );
    case 'balance':
      return line(
        `${percent(check.share)} of the rows are ${q.nouns} that ${q.past}`,
        level === 'ok'
          ? 'Rare outcomes get more weight in training. No rows are copied or made up.'
          : `More than half. Check in the data map that the outcome means “${q.past}”, and not the opposite.`,
      );
    case 'no_day':
      return line(
        `${many(check.found)} left out of training`,
        'Their outcome is known, but not the day it was recorded.',
      );
    case 'gone':
      return line(
        `${many(check.found)} missing from the newest copy`,
        'Older copies have them. What was known about them until then is still learned from.',
      );
    case 'no_start':
      return line(
        `${many(check.found)} with no start`,
        'They have neither a start date nor a dated row, so they count as if they had always been there.',
      );
    case 'nobody':
      return line(
        'Nobody left to score',
        `For every record the outcome has happened already, or the start is still to come. Add ${q.nouns} that are active now.`,
      );
    case 'stopped':
      return line(
        `“${check.label}” stops on ${day(check.last)}`,
        'From then on its facts stay as they were on that day, because everybody would seem to have gone quiet. Copy it again, or leave it out.',
        { do: 'leave-out', what: check.leave_out },
      );
    case 'no_leak':
      return line(
        'Nothing gives the answer away',
        'No fact predicts the outcome suspiciously well by itself, and nothing from after the reference date is used.',
      );
    case 'leak_alone':
    case 'leak_filled':
    case 'leak_value':
    case 'leak_covers': {
      const next = { do: 'leave-out', what: check.leave_out } as const;
      // The model would look perfect in its test and fail in use, so there is no way round it (8.1)
      const never = level === 'stop' ? ' Training cannot start until it is left out.' : '';
      const title = `“${check.label}” ${level === 'stop' ? 'gives' : 'may give'} the answer away`;
      if (check.code === 'leak_alone')
        return line(
          title,
          `By itself it puts ${q.nouns} that ${q.past} above ${q.nouns} that ${q.stay} ${Math.round(check.ranked * 100)} times in 100. It was probably filled in or changed because they ${q.past}.${never}`,
          next,
        );
      const there = {
        leak_filled: 'It is filled in for',
        leak_value: 'One of its values belongs to',
        leak_covers: 'It has rows for',
      }[check.code];
      const why = check.yes > check.rest ? 'written down' : 'emptied or removed';
      return line(
        title,
        `${there} ${percent(check.yes)} of ${q.nouns} that ${q.past} and ${percent(check.rest)} of the others. It was probably ${why} because they ${q.past}.${never}`,
        next,
      );
    }
  }
}
const day = (at: string) =>
  new Date(`${at}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
