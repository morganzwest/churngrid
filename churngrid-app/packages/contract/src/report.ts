import { z } from 'zod';
import { Day } from './engine.ts';
import { percent, pounds, short, sure } from './figures.ts';
import { ImpactResult, MonthResult } from './model.ts';
import { HORIZONS, Question } from './settings.ts';

const count = z.int().min(0);
const amount = z.number().min(0);
const chance = z.number().min(0).max(1);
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
  run: z.strictObject({ day: Day, version: count, records: count, high: count, value: amount.nullable() }),
  /** Where high and medium risk began in that run. */
  bands: z.strictObject({ high: chance, medium: chance }),
  /** The last run before this month. Null when another version made it, because then a difference says nothing. */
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
        money: amount.nullable(),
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
      horizon: z.union(HORIZONS.map((d) => z.literal(d))),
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

const number = (n: number) => n.toLocaleString('en-GB');
const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const inHundred = (share: number | null) => Math.round((share ?? 0) * 100);
/** As on the page of the forecast, where amounts are often within a few per cent of each other. */
const near = (amount: number) => short(amount, 4);
function change(before: number, after: number, write: (n: number) => string): string {
  const [from, to] = [write(before), write(after)];
  return from === to ? 'No change' : `${after > before ? '+' : '−'}${write(Math.abs(after - before))}`;
}

interface ReportWords {
  title: string;
  /** The whole report in a few sentences. */
  summary: string[];
  figures: { name: string; value: string; note: string }[];
  /** What it is about, at the start, at the end, and the change. */
  month: [string, string, string, string][];
  /** Beside the list of those who left. */
  left: string;
  forecast: { title: string; about: string; range: string; rows: [string, string, string][] } | null;
  notes: { title: string; text: string }[];
}

/** What a report says, the same on the page and in the PDF. */
export function reportWords(data: ReportData): ReportWords {
  const { question, run, earlier, flow, warned, forecast, contact, past } = data;
  const { noun, nouns, past: gone, stay } = question;
  const many = (n: number) => `${number(n)} ${n === 1 ? noun : nouns}`;
  const inMonth = monthName(data.month).split(' ')[0];
  const { before, after, joined, left } = flow;
  const paid = before.money !== null && after.money !== null;
  const ahead = forecast ? `in ${forecast.months.length - 1} month${forecast.months.length === 2 ? '' : 's'}` : '';
  const large = forecast?.large;
  const end = forecast?.months.at(-1);

  const moved = earlier ? run.high - earlier.high : 0;
  const risk = [
    `${many(run.high)} ${run.high === 1 ? 'was' : 'were'} at high risk on ${dayName(run.day)}`,
    earlier &&
      (moved === 0
        ? `the same as on ${dayName(earlier.day)}`
        : `${number(Math.abs(moved))} ${moved > 0 ? 'more' : 'fewer'} than on ${dayName(earlier.day)}`),
  ].filter(Boolean);
  const value = run.value === null ? '' : ` All ${nouns} together carried ${short(run.value)} of value at risk.`;
  const lost = left.money === null ? '' : `, taking ${pounds(left.money)} of monthly revenue with them`;
  const known =
    left.records === 0
      ? ''
      : warned.scored === 0
        ? ' Nobody among them had been scored before.'
        : warned.scored === 1
          ? ` The one with an earlier score had ${warned.marked === 1 ? '' : 'not '}been marked as medium or high risk.`
          : ` ${number(warned.marked)} of the ${number(warned.scored)} with an earlier score had been marked as medium or high risk.`;

  const kept = (share: number | null) => Math.max(0, (contact?.contacts ?? 0) * (share ?? 0));
  const ofContact = {
    more_staying: `Contact is linked to about ${number(Math.round(kept(contact?.difference ?? null)))} ${nouns} who ${stay}${contact?.money ? `, worth roughly ${short(kept(contact.difference) * contact.money * 12)} a year` : ''}. The likely range is ${number(Math.round(kept(contact?.low ?? null)))} to ${number(Math.round(kept(contact?.high ?? null)))}.`,
    more_leaving: `${capital(nouns)} who were contacted ${gone} more often than similar ones. Look at who was chosen before you conclude anything from it.`,
    no_clear_difference: '',
    too_early: '',
    unconfirmed: '',
  };
  const shares = `${inHundred(contact?.contacted ?? null)} in 100 of the ${nouns} who were contacted ${gone}, against ${inHundred(contact?.similar ?? null)} in 100 of similar ones whom nobody had contacted.`;
  const compared = {
    more_staying: `${shares} That was so two months in a row. People choose whom to contact, so this is a link and not proof.`,
    more_leaving: `${shares} That was so two months in a row. This can happen when people call the ones they already know are going, so it is a link and not proof.`,
    no_clear_difference: `${shares} That is close enough to be luck.`,
    too_early: `It is too early to say. Not enough contacts have been followed for the whole time.`,
    unconfirmed: 'There is no answer yet. A report gives one only when two months in a row say the same.',
  };

  return {
    title: `${monthName(data.month)} report`,
    summary: [
      `${risk.join(', ')}.${value}`,
      left.records === 0
        ? `No ${nouns} ${gone} in ${inMonth}.`
        : `${many(left.records)} ${gone} in ${inMonth}${lost}.${known}`,
      ...(contact && ofContact[contact.answer] ? [ofContact[contact.answer]] : []),
      ...(forecast && end
        ? [
            large
              ? `${large.name ?? large.id} brings in ${percent(large.money / forecast.total)} of the monthly revenue of ${near(forecast.total)}. ${capital(ahead)} that is likely to be about ${near(large.others.expected + large.money)} if they stay, and ${near(large.others.expected)} if they leave.`
              : `Monthly revenue from the ${nouns} of ${dayName(forecast.day)} is expected to go from ${near(forecast.total)} to ${near(end.expected)} ${ahead}, if nothing is done differently.`,
          ]
        : []),
    ],
    figures: [
      { name: 'At high risk', value: number(run.high), note: `Of ${many(run.records)} scored` },
      {
        name: 'Value at risk',
        value: run.value === null ? 'Not known' : short(run.value),
        note: run.value === null ? `Nothing says what a ${noun} pays` : 'Chance × contract value',
      },
      {
        name: capital(gone),
        value: number(left.records),
        note: left.money === null ? `In ${inMonth}` : `${pounds(left.money)} a month`,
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
      [`${capital(nouns)} who ${gone}`, '', '', left.records > 0 ? `−${number(left.records)}` : '0'],
      ...(paid
        ? ([
            [
              'Monthly revenue',
              pounds(before.money ?? 0),
              pounds(after.money ?? 0),
              change(before.money ?? 0, after.money ?? 0, pounds),
            ],
            ...(joined ? [[`From new ${nouns}`, '', '', joined.money ? `+${pounds(joined.money)}` : pounds(0)]] : []),
            [`Lost with ${nouns} who ${gone}`, '', '', left.money ? `−${pounds(left.money)}` : pounds(0)],
          ] as [string, string, string, string][])
        : []),
    ],
    left:
      left.records === 0
        ? `No ${nouns} ${gone} in the month.`
        : data.left.length === 0
          ? 'Nobody is listed here any more.'
          : `And what the last score before that day said.${left.records > data.left.length ? ` These are the ones who paid the most. ${number(left.records - data.left.length)} more ${gone}.` : ''}`,
    forecast: forecast && {
      title: `What the ${nouns} of ${dayName(forecast.day)} are likely to pay`,
      about: `Monthly revenue if nothing is done differently, by version ${forecast.version}. New ${nouns} and other prices are not in it.`,
      range: large
        ? `The likely range is too narrow here, because ${large.name ?? large.id} either stays or leaves. The chance that they ${question.will} ${ahead} is ${sure(large.chance).toLowerCase()}.${large.second ? ` ${large.second.name ?? large.second.id} brings in much of the rest, so these figures can be far out.` : ''}`
        : 'The likely range should hold 8 times in 10.',
      rows: forecast.months.map(({ expected, low, high }, i) => [
        i === 0 ? 'Today' : `After ${i * 30} days`,
        pounds(expected),
        i === 0 ? '' : `${pounds(low)} to ${pounds(high)}`,
      ]),
    },
    notes: [
      {
        title: 'Did contact work?',
        text: contact
          ? `${compared[contact.answer]} Worked out on ${dayName(contact.day)}.`
          : 'No finished action has been compared yet.',
      },
      {
        title: 'Did past scores come true?',
        text: past
          ? `On ${dayName(past.day)}, version ${past.version} expected about ${number(Math.round(past.expected))} of ${many(past.records)} to have ${gone} within ${past.horizon} days. In fact ${number(past.left)} had.`
          : 'Nobody can say yet. The first answer comes once the days that a run looked ahead have passed.',
      },
      {
        title: 'How to read this',
        text: `A chance is worked out by a model that learned from past ${nouns}, using only what was known at the time. A chance of 20% means that about 20 in 100 ${nouns} like this one ${gone}. Value at risk is the chance times what the contract is worth. Amounts are what each ${noun} pays today, so earlier prices are not shown.`,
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
  const fewer = (all: { records: number; money: number | null }) => ({
    records: less(all.records, gone.length),
    money: lessMoney(all.money, gone),
  });
  const scored = gone.filter((r) => r.chance !== null);
  return {
    ...data,
    changed: day,
    run: {
      ...run,
      records: less(run.records, risky.length),
      high: less(run.high, risky.filter((r) => r.chance >= bands.high).length),
      value: lessMoney(
        run.value,
        risky.map((r) => ({ money: r.value })),
      ),
    },
    flow: { ...flow, before: fewer(flow.before), left: fewer(flow.left) },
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
