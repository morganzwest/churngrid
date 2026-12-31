import { z } from 'zod';
import { Day } from './engine.ts';
import { percent, pounds, short, sure } from './figures.ts';
import { ImpactResult, MonthResult } from './model.ts';
import { capital, HORIZONS, pastAlone, pastOfOne, Question, untested } from './settings.ts';

const count = z.int().min(0);
const amount = z.number().min(0);
const chance = z.number().min(0).max(1);
const horizon = z.union(HORIZONS.map((d) => z.literal(d)));
export const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** A name is null when the report shows IDs only, and then it is not in the file at all. */
const record = { id: z.string(), name: z.string().nullable() };
const Named = z.strictObject(record);
/** In each of the two lists, so that a report stays two pages long. Everybody is counted. */
export const REPORT_LISTED = 10;

/**
 * What a monthly report froze (FR-160, FR-161). Everything that it says in words is worked out from this, so that the
 * page, the PDF and the fingerprint are always about the same figures.
 */
export const ReportData = z.strictObject({
  month: Month,
  workspace: z.string(),
  question: Question,
  made: Day,
  /** When a record was erased from it. */
  changed: Day.nullable(),
  names: z.boolean(),
  /** The scoring run nearest to the end of the month. */
  run: z.strictObject({
    day: Day,
    version: count,
    /** How many days ahead its chances look. */
    horizon,
    records: count,
    high: count,
    value: amount.nullable(),
    /** How many are not in the value, because nothing says what they pay. */
    unvalued: count,
  }),
  /** Which of the versions behind the chances and the forecast nobody could test. Older reports do not say. */
  untested: z.array(count).default([]),
  /** Where high and medium risk began in that run. */
  bands: z.strictObject({ high: chance, medium: chance }),
  /**
   * The last run before this month, counted from the same chance on. Null when another version made it, because then a
   * difference says nothing.
   */
  earlier: z.strictObject({ day: Day, high: count }).nullable(),
  flow: MonthResult.omit({ who: true }),
  /** Those who left, who paid the most first. The chance is the last one that they got before that day. */
  left: z
    .array(
      z.strictObject({
        ...record,
        day: Day,
        money: amount.nullable(),
        chance: chance.nullable(),
        band: z.enum(['high', 'medium', 'low']).nullable(),
        /** They came in the same month, so they are not among those who were there before it. */
        joined: z.boolean(),
      }),
    )
    .max(REPORT_LISTED),
  /** How many of all who left had a score, and for how many of these it was a medium or high risk. */
  warned: z.strictObject({ scored: count, marked: count }),
  top: z
    .array(
      z.strictObject({
        ...record,
        owner: z.string().nullable(),
        // As it is in the data, where a credit is below zero
        money: z.number().nullable(),
        chance,
        value: amount.nullable(),
      }),
    )
    .max(REPORT_LISTED),
  forecast: z
    .strictObject({
      day: Day,
      version: count,
      total: amount,
      months: z.array(z.strictObject({ expected: amount, low: amount, high: amount })).min(2),
      /** One record that brings in 30% of the money or more. It either stays or leaves, so there are two forecasts. */
      large: z
        .strictObject({
          ...record,
          money: amount,
          chance,
          others: z.strictObject({ expected: amount, low: amount, high: amount }),
          second: Named.nullable(),
        })
        .nullable(),
    })
    .nullable(),
  contact: z
    .strictObject({
      day: Day,
      /** `unconfirmed`: a difference that was not the same a month before, so the report does not say which (FR-146). */
      answer: z.enum([...ImpactResult.shape.all.shape.answer.options, 'unconfirmed']),
      contacts: count,
      contacted: chance.nullable(),
      similar: chance.nullable(),
      difference: z.number().nullable(),
      low: z.number().nullable(),
      high: z.number().nullable(),
      money: amount.nullable(),
    })
    .nullable(),
  /** The newest run of which it was known by the end of the month whether it came true. */
  past: z
    .strictObject({
      day: Day,
      version: count,
      horizon,
      records: count,
      expected: amount,
      left: count,
    })
    .nullable(),
});
export type ReportData = z.infer<typeof ReportData>;

export const reportName = (number: number) => `REP-${String(number).padStart(3, '0')}`;
export const monthName = (month: string) =>
  new Date(`${month}-01`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const dayName = (day: string) =>
  new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Where there is little room and the year is plain, such as "28 Nov". */
export const shortDay = (day: string) =>
  new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const number = (n: number) => n.toLocaleString('en-GB');
const inHundred = (share: number | null) => Math.round((share ?? 0) * 100);
/** As on the page of the forecast, where amounts are often within a few per cent of each other. */
const near = (amount: number) => short(amount, 4);
/** From the rounded figures, because people add up what they see. */
function change(before: number, after: number, write: (n: number) => string): string {
  const by = Math.round(after) - Math.round(before);
  return by === 0 ? 'No change' : `${by > 0 ? '+' : '−'}${write(Math.abs(by))}`;
}

interface Figure {
  name: string;
  value: string;
  note: string;
}
interface ReportWords {
  title: string;
  /** The whole report in a few sentences. */
  summary: string[];
  figures: Figure[];
  /** What it is about, at the start, at the end, and the change. */
  month: [string, string, string, string][];
  /** The list of those with the most to lose. */
  top: { title: string; about: string };
  /** Beside the list of those who left. */
  left: string;
  forecast: {
    title: string;
    about: string;
    range: string;
    rows: [string, string, string][];
    /** In place of a chart, when one record brings in so much that it all depends on that one. */
    either: Figure[] | null;
  } | null;
  notes: { title: string; text: string }[];
}

/** What a report says, the same on the page and in the PDF. */
export function reportWords(data: ReportData): ReportWords {
  const { question, run, bands, earlier, flow, warned, forecast, contact, past } = data;
  const { noun, nouns, past: gone, will, stay } = question;
  const many = (n: number) => `${number(n)} ${n === 1 ? noun : nouns}`;
  const did = (n: number, words = gone) => (n === 1 ? pastOfOne(words) : words);
  const inMonth = monthName(data.month).split(' ')[0];
  const { before, after, joined, left } = flow;
  const paid = before.money !== null && after.money !== null;
  const ahead = forecast ? `in ${forecast.months.length - 1} month${forecast.months.length === 2 ? '' : 's'}` : '';
  const large = forecast?.large;
  const called = ({ id, name }: { id: string; name: string | null }) => name ?? id;
  const end = forecast?.months.at(-1);

  const moved = earlier ? run.high - earlier.high : 0;
  const compared = earlier
    ? `, ${moved === 0 ? 'the same as' : `${number(Math.abs(moved))} ${moved > 0 ? 'more' : 'fewer'} than`} on ${dayName(earlier.day)}.`
    : '. There is no earlier count to compare this with.';
  const value =
    run.value === null
      ? ''
      : ` All ${nouns} together carried ${short(run.value)} of value at risk${run.unvalued > 0 ? `, without the ${number(run.unvalued)} whose amount is not known` : ''}.`;
  const lost = left.money ? `, which ${left.records === 1 ? '' : 'together '}paid ${pounds(left.money)} a month` : '';
  const marked = warned.marked > 0 ? 'had been marked' : 'had not been marked';
  const known =
    left.records === 1
      ? ` It ${warned.scored === 0 ? 'had not been scored before' : `${marked} as medium or high risk`}.`
      : warned.scored === 0
        ? ' None of them had been scored before.'
        : warned.scored === 1
          ? ` One of them had been scored before, and it ${marked} as medium or high risk.`
          : ` ${number(warned.marked)} of the ${number(warned.scored)} with an earlier score had been marked as medium or high risk.`;

  const kept = (share: number | null) => Math.round(Math.max(0, (contact?.contacts ?? 0) * (share ?? 0)));
  const stayed = kept(contact?.difference ?? null);
  const ofContact = {
    more_staying: `Contact is linked to about ${many(stayed)} that ${did(stayed, stay)}${contact?.money ? `, worth roughly ${short(Math.max(0, contact.contacts * (contact.difference ?? 0)) * contact.money * 12)} a year` : ''}. The true number should be between ${number(kept(contact?.low ?? null))} and ${number(kept(contact?.high ?? null))}, 19 times in 20.`,
    more_leaving: `${capital(nouns)} that were contacted ${gone} more often than similar ones. Look at which were chosen before you conclude anything from it.`,
    no_clear_difference: '',
    too_early: '',
    unconfirmed: '',
  };
  const shares = `${inHundred(contact?.contacted ?? null)} in 100 of the ${nouns} that were contacted ${gone}, against ${inHundred(contact?.similar ?? null)} in 100 of similar ones that nobody had contacted.`;
  const answers = {
    more_staying: `${shares} That was so two months in a row. People choose which ones to contact, so this is a link and not proof.`,
    more_leaving: `${shares} That was so two months in a row. This can happen when people call the ones they already worry about, so it is a link and not proof.`,
    no_clear_difference: `${shares} That is close enough to be luck.`,
    too_early: `It is too early to say. Not enough contacts have been followed for the whole time.`,
    unconfirmed: 'There is no answer yet. A report gives one only when two months in a row say the same.',
  };
  const expected = forecast &&
    end && [
      large
        ? `${called(large)} brings in ${percent(large.money / forecast.total)} of the monthly revenue of ${near(forecast.total)}. ${capital(ahead)} that is likely to be about ${near(large.others.expected + large.money)}, or ${near(large.others.expected)} without ${called(large)}.`
        : `Monthly revenue from the ${nouns} of ${dayName(forecast.day)} is expected to ${near(end.expected) === near(forecast.total) ? `stay at about ${near(forecast.total)}` : `go from ${near(forecast.total)} to ${near(end.expected)}`} ${ahead}, if nothing is done differently.`,
    ];

  return {
    title: `${monthName(data.month)} report`,
    summary: [
      `${many(run.high)} ${run.high === 1 ? 'was' : 'were'} at high risk on ${dayName(run.day)}${compared}${value}`,
      left.records > 0
        ? `${many(left.records)} ${did(left.records)} in ${inMonth}${lost}.${known}`
        : data.changed
          ? `No ${nouns} that ${gone} in ${inMonth} are listed.`
          : `No ${nouns} ${gone} in ${inMonth}.`,
      ...(contact && ofContact[contact.answer] ? [ofContact[contact.answer]] : []),
      ...(expected ?? []),
      ...(data.untested.length > 0 ? [untested(data.untested, question)] : []),
    ],
    figures: [
      {
        name: 'At high risk',
        value: number(run.high),
        note: `Of ${many(run.records)}, ${shortDay(run.day)}`,
      },
      {
        name: 'Value at risk',
        value: run.value === null ? 'Not known' : short(run.value),
        note: run.value === null ? 'No amounts are known' : 'Chance × contract value',
      },
      {
        name: pastAlone(gone),
        value: number(left.records),
        // Those whose amount nobody knows add up to nothing
        note:
          left.money === null || (left.money === 0 && left.records > 0)
            ? `In ${inMonth}`
            : `${pounds(left.money)} a month`,
      },
      {
        name: 'Monthly revenue',
        value: after.money === null ? 'Not known' : near(after.money),
        note: paid
          ? `${change(before.money ?? 0, after.money ?? 0, pounds)} in ${inMonth}`
          : `At the end of ${inMonth}`,
      },
    ],
    month: [
      [capital(nouns), number(before.records), number(after.records), change(before.records, after.records, number)],
      ...(joined
        ? [
            [`New ${nouns}`, '', '', joined.records ? `+${number(joined.records)}` : '0'] as [
              string,
              string,
              string,
              string,
            ],
          ]
        : []),
      [`${capital(nouns)} that ${gone}`, '', '', left.records > 0 ? `−${number(left.records)}` : '0'],
      ...(paid
        ? ([
            [
              'Monthly revenue',
              pounds(before.money ?? 0),
              pounds(after.money ?? 0),
              change(before.money ?? 0, after.money ?? 0, pounds),
            ],
            ...(joined
              ? [[`Paid by new ${nouns}`, '', '', joined.money ? `+${pounds(joined.money)}` : pounds(0)]]
              : []),
            [`Paid by ${nouns} that ${gone}`, '', '', left.money ? `−${pounds(left.money)}` : pounds(0)],
          ] as [string, string, string, string][])
        : []),
    ],
    top: {
      title: run.value === null ? `Highest chance to ${will}` : 'Highest value at risk',
      about: `Scored on ${dayName(run.day)} by version ${run.version}.`,
    },
    left:
      data.left.length === 0
        ? left.records === 0 && !data.changed
          ? `No ${nouns} ${gone} in the month.`
          : `No ${nouns} are listed here.`
        : `The chance is from the last score before that day.${left.records > data.left.length ? ` ${left.money === null ? 'Not all are listed.' : 'These are the ones that paid the most.'} ${number(left.records - data.left.length)} more ${did(left.records - data.left.length)}.` : ''}`,
    forecast: forecast && {
      title: `What the ${nouns} of ${dayName(forecast.day)} are likely to pay`,
      about: `Monthly revenue if nothing is done differently, by version ${forecast.version}. New ${nouns} and other prices are not in it.`,
      range: large
        ? `So much depends on ${called(large)} that there are two figures here and not one. The chance that ${called(large)} will ${will} ${ahead} is ${sure(large.chance).toLowerCase()}.${large.second ? ` ${called(large.second)} brings in much of the rest, so even these figures can be far out.` : ''}`
        : 'The shaded part is the likely range, which should hold 8 times in 10.',
      rows: forecast.months.map(({ expected, low, high }, i) => [
        i === 0 ? dayName(forecast.day) : `After ${i * 30} days`,
        pounds(expected),
        i === 0 ? '' : `${pounds(low)} to ${pounds(high)}`,
      ]),
      either: large
        ? [
            { name: 'If it does not happen', more: large.money },
            { name: 'If it happens', more: 0 },
          ].map(({ name, more }) => ({
            name: `${name}, ${ahead}`,
            value: near(large.others.expected + more),
            note: `Likely ${near(large.others.low + more)} to ${near(large.others.high + more)}`,
          }))
        : null,
    },
    notes: [
      {
        title: 'Did contact work?',
        text: contact
          ? `${answers[contact.answer]} Worked out on ${dayName(contact.day)}.`
          : 'No finished action has been compared yet.',
      },
      {
        title: 'Did past scores come true?',
        text: past
          ? `On ${dayName(past.day)}, version ${past.version} expected about ${number(Math.round(past.expected))} of ${many(past.records)} to ${will} within ${past.horizon} days. In fact ${number(past.left)} ${did(past.left)}.`
          : `It is too early to say. The first answer comes ${run.horizon} days after the first scores.`,
      },
      {
        title: 'How to read this',
        text: `The chance says how likely each ${noun} is to ${will} within ${run.horizon} days of being scored. High risk is ${percent(bands.high)} or more, and medium risk is ${percent(bands.medium)} or more. It comes from a model that learned from past ${nouns}, using only what was known at the time. Of 100 ${nouns} with a chance of 20%, about 20 can be expected to ${will}. Value at risk is the chance times what the contract is worth. Amounts are what each ${noun} pays today, so earlier prices are not shown.`,
      },
    ],
  };
}

/**
 * The report without records that were erased, and without what they added to the figures beside the lists. Undefined
 * when none of the lists names them: then nothing in it is about them.
 */
export function withoutRecords(data: ReportData, ids: ReadonlySet<string>, day: string): ReportData | undefined {
  const { run, flow, warned, bands, forecast } = data;
  const { joined } = flow;
  const gone = data.left.filter((r) => ids.has(r.id));
  const risky = data.top.filter((r) => ids.has(r.id));
  const { large } = forecast ?? {};
  const alone = Boolean(large && (ids.has(large.id) || (large.second && ids.has(large.second.id))));
  if (gone.length + risky.length === 0 && !alone) return;
  const less = (n: number, by: number) => Math.max(0, n - by);
  const lessMoney = (from: number | null, of: { money: number | null }[]) =>
    from === null
      ? null
      : less(
          from,
          of.reduce((sum, r) => sum + (r.money ?? 0), 0),
        );
  const fewer = (all: { records: number; money: number | null }, by: typeof gone) => ({
    records: less(all.records, by.length),
    money: lessMoney(all.money, by),
  });
  const came = gone.filter((r) => r.joined);
  const high = risky.filter((r) => r.chance >= bands.high).length;
  const scored = gone.filter((r) => r.chance !== null);
  return {
    ...data,
    changed: day,
    run: {
      ...run,
      records: less(run.records, risky.length),
      high: less(run.high, high),
      unvalued: less(run.unvalued, risky.filter((r) => r.value === null).length),
      value: lessMoney(
        run.value,
        risky.map((r) => ({ money: r.value })),
      ),
    },
    // They may have been at high risk before as well, and nobody knows, so there is nothing to compare any more
    earlier: risky.length + gone.length > came.length ? null : data.earlier,
    flow: {
      ...flow,
      before: fewer(
        flow.before,
        gone.filter((r) => !r.joined),
      ),
      joined: joined && fewer(joined, came),
      left: fewer(flow.left, gone),
    },
    warned: {
      scored: less(warned.scored, scored.length),
      marked: less(warned.marked, scored.filter((r) => r.band !== 'low').length),
    },
    left: data.left.filter((r) => !ids.has(r.id)),
    top: data.top.filter((r) => !ids.has(r.id)),
    // It was mostly about them
    forecast: alone ? null : forecast,
  };
}

export interface ReportSettings {
  /** Made by the clock, on the 2nd of each month. */
  auto: boolean;
  names: boolean;
}
