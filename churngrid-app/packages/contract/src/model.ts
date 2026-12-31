import { z } from 'zod';
import { Day, FilePass, Fingerprint, Value } from './engine.ts';
import { ColumnType } from './reading.ts';
import { CompanyAnswer, DataMap, Fact, JevAnswers, OneRecord, Prepared, Recipe, TableCopies } from './recipe.ts';

/** Training, scoring and watching (sections 8 and 9 of the plan). Nothing here holds a row to learn from. */
const TableId = TableCopies.shape.table;
const count = z.int().min(0);
const Chance = z.number().min(0).max(1);
const FactKey = z.string().min(1).max(200);
const Label = z.string().min(1).max(200);
// Out of 100. When strong reasons pull against each other, one alone can be more than that
const Points = z.number();

/** A number of days ahead. */
export const Window = z.union([z.literal(30), z.literal(60), z.literal(90), z.literal(180)]);
export type Window = z.infer<typeof Window>;

export const Method = z.enum(['boosted_trees', 'random_forest', 'logistic_regression']).meta({ id: 'Method' });
export type Method = z.infer<typeof Method>;

/** One version in storage: two files of plain data, and the fingerprint of both together (FR-78, FR-79). */
export const Bundle = z
  .strictObject({ manifest: FilePass, model: FilePass, fingerprint: Fingerprint })
  .meta({ id: 'Bundle' });
export type Bundle = z.infer<typeof Bundle>;

export const TrainRequest = z
  .strictObject({
    do: z.literal('train'),
    dataset: z.strictObject({ file: FilePass, fingerprint: Fingerprint }),
    methods: z.array(Method).min(1).max(3),
    seed: z.int().min(0).max(1_000_000),
    // Where the version goes. Both are written once
    manifest: FilePass,
    model: FilePass,
  })
  .meta({ id: 'TrainRequest' });
export type TrainRequest = z.infer<typeof TrainRequest>;

/** In words on the version page (FR-75). `too_few`: under 10 records with a "yes" in the test, so nobody can say. */
export const Quality = z.enum(['too_few', 'guessing', 'weak', 'useful', 'good']).meta({ id: 'Quality' });
export type Quality = z.infer<typeof Quality>;

/** Working down the list, riskiest first: after `rows` of them, `found` really were a "yes". */
const Found = z.strictObject({ rows: count, found: z.number().min(0) });

/** How one method did on rows it never saw (section 8.3). One row is one record on one reference date. */
export const Tested = z
  .strictObject({
    method: Method,
    rows: count,
    yes: count,
    // How many different records those are
    records: count,
    yes_records: count,
    quality: Quality,
    // The share of pairs, one "yes" and one "no", that it puts the right way round
    ranking: Chance,
    average_precision: Chance,
    brier: Chance,
    // The same for somebody who always says the average
    brier_average: Chance,
    // Of its riskiest tenth. One record counts once for each month of the test, so how many different ones there are, and
    // how many of those left, is said too
    tenth: z.strictObject({ rows: count, found: count, by_chance: count, records: count, yes_records: count }),
  })
  .meta({ id: 'Tested' });
export type Tested = z.infer<typeof Tested>;

/** How a window did on months of its own (FR-141). Left out when there were too few to learn from or to be tested on. */
export const WindowTested = z
  .strictObject({
    days: Window,
    learned: z.boolean(),
    // With nothing learned these are zero, null and empty
    rows: count,
    expected: z.number().min(0),
    left: count,
    // Those are rows. This many different records, and this many of them left
    records: count,
    left_records: count,
    ranking: Chance.nullable(),
    // For each month of the test. What the forecast is widened by
    dates: z
      .array(
        z
          .strictObject({ as_of: Day, rows: count, expected: z.number().min(0), left: count })
          .meta({ id: 'MonthTested' }),
      )
      .max(400),
  })
  .meta({ id: 'WindowTested' });
export type WindowTested = z.infer<typeof WindowTested>;

/**
 * How it did for some of them, such as one sector or those who are new (FR-172). One value of a fact, or from `low` up to
 * and not including `high`. With none of the three it is those of whom the fact is not known.
 */
export const GroupTested = z
  .strictObject({
    fact: FactKey,
    label: Label,
    unit: Fact.shape.unit,
    value: z.string().max(200).nullable(),
    low: z.number().nullable(),
    high: z.number().nullable(),
    rows: count,
    records: count,
    yes: count,
    yes_records: count,
    // How many rows were expected to be a "yes"
    expected: count,
    // Of the "yes" rows, those in the riskiest tenth of everybody
    found: count,
    // Null with too few to say
    ranking: Chance.nullable(),
    // The same in the other groups of the fact, which is what it is compared with
    others: Chance.nullable(),
    // Whether there are enough to say anything about it
    enough: z.boolean(),
    // What luck does not explain: it tells who will be a "yes" from who will not less well than in the other groups of
    // the fact, or more or fewer were a "yes" than it said
    findings: z.array(z.enum(['harder_to_tell', 'more_left', 'fewer_left'])).max(2),
    // 1 for the group with the clearest finding, and so on. Null without one
    place: z.int().min(1).nullable(),
  })
  .meta({ id: 'GroupTested' });
export type GroupTested = z.infer<typeof GroupTested>;

export const TrainResult = z
  .strictObject({
    fingerprint: Fingerprint,
    // Of the two files, for the pass that reads them
    sizes: z.strictObject({ manifest: count, model: count }),
    method: Method,
    seed: count,
    engine: z.string().min(1).max(60),
    libraries: z.record(z.string(), z.string()),
    rows: count,
    records: count,
    yes_records: count,
    // Fewer than 100 records with a "yes", or fewer than 25 in the test (FR-65)
    low_confidence: z.boolean(),
    split: z.strictObject({
      kind: z.enum(['time', 'random']),
      // The months it was tested on. Null when it was split at random
      from: Day.nullable(),
      to: Day.nullable(),
      // At random although there are dates, because there are too few of them
      few_dates: z.boolean(),
      train: count,
      gap: count,
      test: count,
    }),
    // The method chosen comes first
    methods: z.array(Tested).min(1).max(3),
    curve: z.array(Found.extend({ chance: Chance })).max(600),
    // At each whole number of points: how many score that or more, and how many of those were a "yes"
    lines: z.array(z.strictObject({ at: z.int().min(1).max(99), rows: count, found: count })).length(99),
    // Eight equal groups, lowest scores first
    groups: z.array(z.strictObject({ rows: count, said: Chance, happened: Chance })).max(8),
    // The single best column to sort by. Null when there is none (FR-74)
    rule: z
      .strictObject({
        fact: FactKey,
        label: Label,
        // For a category: those with this value come first, or last when `highest_first` is false
        value: z.string().max(200).nullable(),
        highest_first: z.boolean(),
        ranking: Chance,
        found: count,
        curve: z.array(Found).max(600),
        // The version finds no more in the riskiest tenth than this, or no more than luck could
        as_good: z.boolean(),
      })
      .nullable(),
    // The average push of each fact, up or down, in points. Strongest first
    drives: z.array(z.strictObject({ fact: FactKey, label: Label, points: z.number().min(0) })).max(1000),
    windows: z.array(WindowTested).max(4),
    // Empty when the version is no use to anybody, or no fact has groups. Versions from before this was looked at do not
    // say
    by_group: z.array(GroupTested).max(150).optional(),
    // What each fact was like, for the controls of "what if" and of a new record
    facts: z
      .array(
        z
          .strictObject({
            fact: Fact,
            low: z.number().nullable(),
            high: z.number().nullable(),
            values: z.array(z.string().max(200)).max(40),
          })
          .meta({ id: 'FactRange' }),
      )
      .max(1000),
  })
  .meta({ id: 'TrainResult' });
export type TrainResult = z.infer<typeof TrainResult>;
/** Whether its test says anything. With "too few to judge" nobody could test it, and every score says so (FR-183). */
export const isTested = ({ methods }: Pick<TrainResult, 'methods'>): boolean => methods[0]?.quality !== 'too_few';

/** A table as it is, with none of its rows. */
export const TableShape = z
  .strictObject({
    table: TableId,
    name: Label,
    columns: z
      .array(z.strictObject({ name: z.string().min(1).max(80), type: ColumnType }))
      .min(1)
      .max(200),
  })
  .meta({ id: 'TableShape' });
export type TableShape = z.infer<typeof TableShape>;

/** One record, answered at once by the running engine and not by a job (section 11.2). */
export const ScoreRequest = z
  .strictObject({
    bundle: Bundle,
    // The ones this version learned with
    map: DataMap,
    recipe: Recipe,
    tables: z.array(TableShape).min(1).max(51),
    as_of: Day,
    one: OneRecord,
    // Facts to put in place of its own, for "what if" (FR-84)
    move: z.array(z.strictObject({ fact: FactKey, value: Value })).max(100),
  })
  .meta({ id: 'ScoreRequest' });
export type ScoreRequest = z.infer<typeof ScoreRequest>;

export const Reason = z
  .strictObject({
    fact: FactKey,
    label: Label,
    value: Value,
    // With `starting_point`, all of them add up to the chance
    points: Points,
    // The same push on the scale the method works with inside (FR-87)
    raw: z.number(),
  })
  .meta({ id: 'Reason' });
export const Warning = z
  .strictObject({ field: z.string().max(300).nullable(), message: z.string().min(1).max(500) })
  .meta({ id: 'Warning' });
export type Warning = z.infer<typeof Warning>;

export const Chances = z
  .strictObject({
    '30': Chance.optional(),
    '60': Chance.optional(),
    '90': Chance.optional(),
    '180': Chance.optional(),
  })
  .meta({ id: 'Chances' });
export const ScoreResult = z
  .strictObject({
    record_id: z.string().min(1).max(200),
    probability: Chance,
    // The chance of a record with nothing unusual about it. Not the average, which is usually higher
    starting_point: Chance,
    // Only when the version learned more than one window
    chances: Chances.optional(),
    // Every fact, the strongest push first
    reasons: z.array(Reason).max(1000),
    warnings: z.array(Warning).max(1000),
  })
  .meta({ id: 'ScoreResult' });
export type ScoreResult = z.infer<typeof ScoreResult>;

/** Exactly one of the two is there. `refused` has a message for each field that has to be put right (FR-81). */
export const ScoreAnswer = z
  .strictObject({ score: ScoreResult.optional(), refused: z.array(Warning).min(1).max(1000).optional() })
  .meta({ id: 'ScoreAnswer' });
export type ScoreAnswer = z.infer<typeof ScoreAnswer>;

/**
 * The rows of one table. Column 0 of `columns` is called `c0` in the file, and so on. The file of the main table has one
 * row for each record, and `told_0` says whether the rows of the first joined table can be told for it (FR-118).
 * It is null for one with no ID of its own in that table.
 */
export const RowsKept = z
  .strictObject({
    table: TableId,
    columns: z.array(z.string().min(1).max(80)).min(1).max(200),
    // For `first` and `until` of `OneRecord`. Null for a table without dates
    first: Day.nullable(),
    until: Day.nullable(),
    rows: count,
    size: count,
  })
  .meta({ id: 'RowsKept' });
export type RowsKept = z.infer<typeof RowsKept>;

/**
 * Everybody who has not left. The file is Parquet with one row for each record, sorted by `record_id`: `name`, `owner`,
 * `money`, `term`, `probability`, `within_30` and so on for each window learned, and for the fact at place 0 of `facts`
 * its `value_0` and its push `points_0`, in points out of 100, and so on.
 *
 * `rows` is for the newest rows of the main table and of each joined one, with the `record_id` they belong to and sorted
 * by it, so that one record can be shown or scored again by itself. All of the tables, or none when nobody wants them.
 */
export const ScoreManyRequest = z
  .strictObject({
    do: z.literal('score'),
    bundle: Bundle,
    prepared: Prepared,
    results: FilePass,
    rows: z.array(z.strictObject({ table: TableId, file: FilePass }).meta({ id: 'RowsFile' })).max(51),
  })
  .meta({ id: 'ScoreManyRequest' });
export type ScoreManyRequest = z.infer<typeof ScoreManyRequest>;

export const ScoreManyResult = z
  .strictObject({
    scored: count,
    as_of: Day,
    starting_point: Chance,
    facts: z.array(Fact).max(1000),
    windows: z.array(Window).max(4),
    results: z.strictObject({ fingerprint: Fingerprint, size: count }),
    // The main table first. Only the tables that the facts are worked out from
    rows: z.array(RowsKept).max(51),
  })
  .meta({ id: 'ScoreManyResult' });
export type ScoreManyResult = z.infer<typeof ScoreManyResult>;

/** The most records that can be sent together. */
export const MOST_SENT = 100_000;
/** One line of the file with records that were sent together. It has a record, or what is wrong with it. */
export const SentLine = z
  .strictObject({
    // Where it was among them, or in the file of whoever sent it
    row: z.int().min(1),
    id: z.string().max(200).nullable(),
    one: OneRecord.optional(),
    problems: z.array(Warning).max(50).optional(),
  })
  .meta({ id: 'SentLine' });
export type SentLine = z.infer<typeof SentLine>;

/** Scores records that are in no source (FR-91). */
export const ScoreSentRequest = z
  .strictObject({
    do: z.literal('sent'),
    bundle: Bundle,
    map: DataMap,
    recipe: Recipe,
    tables: z.array(TableShape).max(51),
    as_of: Day,
    // What has been answered so far about their companies
    companies: z.array(CompanyAnswer).max(MOST_SENT).optional(),
    // And about notes in their rows of other tables
    jev: z.array(JevAnswers).max(300).optional(),
    // Something to say about some of them that the engine cannot know, with the `row` of each
    besides: z.strictObject({ said: Warning, rows: z.array(z.int().min(1)).max(MOST_SENT) }).optional(),
    // A line of JSON for each
    records: FilePass,
    results: FilePass,
  })
  .meta({ id: 'ScoreSentRequest' });
export type ScoreSentRequest = z.infer<typeof ScoreSentRequest>;

/** The file has a row for each line, those with problems too. */
export const ScoreSentResult = z
  .strictObject({
    scored: count,
    refused: count,
    // Null when there was nobody to score
    starting_point: Chance.nullable(),
    facts: z.array(Fact).max(1000),
    windows: z.array(Window).max(4),
    results: z.strictObject({ fingerprint: Fingerprint, size: count }),
  })
  .meta({ id: 'ScoreSentResult' });
export type ScoreSentResult = z.infer<typeof ScoreSentResult>;

/** The results of an earlier run, and what they were an answer to. */
export const PastRun = z
  .strictObject({
    id: z.string().min(1).max(60),
    // Which version made it. Scores of different versions are never compared
    version: z.string().min(1).max(60),
    as_of: Day,
    horizon: Window,
    // Where high risk began
    high: Chance,
    results: FilePass,
  })
  .meta({ id: 'PastRun' });
export type PastRun = z.infer<typeof PastRun>;

/** Whether today's facts still look like the ones it learned from (FR-97). */
export const DriftRequest = z
  .strictObject({ do: z.literal('drift'), bundle: Bundle, prepared: Prepared })
  .meta({ id: 'DriftRequest' });
export type DriftRequest = z.infer<typeof DriftRequest>;
export const DriftResult = z
  .strictObject({
    records: count,
    // The most changed first
    facts: z
      .array(
        z
          .strictObject({
            fact: FactKey,
            label: Label,
            // Population stability index
            change: z.number().min(0),
            state: z.enum(['steady', 'shifting', 'changed']),
          })
          .meta({ id: 'FactChange' }),
      )
      .max(1000),
  })
  .meta({ id: 'DriftResult' });
export type DriftResult = z.infer<typeof DriftResult>;

/** Whether past scores came true (FR-96). */
export const PastRequest = z
  .strictObject({ do: z.literal('past'), prepared: Prepared, runs: z.array(PastRun).max(400) })
  .meta({ id: 'PastRequest' });
export type PastRequest = z.infer<typeof PastRequest>;
export const PastResult = z
  .strictObject({
    // Only runs whose window has passed, oldest first
    runs: z
      .array(
        z
          .strictObject({
            id: z.string(),
            scored: count,
            expected: z.number().min(0),
            left: count,
            high: count,
            high_left: count,
            // Scored then, and not in the data any more, so nobody can say. Not in the counts above
            gone_from_data: count,
          })
          .meta({ id: 'RunChecked' }),
      )
      .max(400),
    // How many are still too recent
    waiting: count,
  })
  .meta({ id: 'PastResult' });
export type PastResult = z.infer<typeof PastResult>;

/** Who came and who left in one month, by the newest copy (FR-160). */
export const MonthRequest = z
  .strictObject({ do: z.literal('month'), prepared: Prepared, first: Day, last: Day })
  .meta({ id: 'MonthRequest' });
export type MonthRequest = z.infer<typeof MonthRequest>;
/** How many, and what they pay a month today. Null when no column says what anybody pays. */
const Many = z.strictObject({ records: count, money: z.number().min(0).nullable() }).meta({ id: 'HowMany' });
export const MonthResult = z
  .strictObject({
    // Active as the month began, and as it ended
    before: Many,
    after: Many,
    // Null when no column says when anybody began. Then all of them count as having been there before
    joined: Many.nullable(),
    left: Many,
    // Those who left, who pays the most first
    who: z
      .array(
        z.strictObject({
          record_id: z.string(),
          name: z.string().nullable(),
          day: Day,
          money: z.number().min(0).nullable(),
          // Came in the same month
          joined: z.boolean(),
        }),
      )
      .max(5000),
  })
  .meta({ id: 'MonthResult' });
export type MonthResult = z.infer<typeof MonthResult>;

/** Monthly revenue to expect from today's records (FR-143, FR-144). */
export const ForecastRequest = z
  .strictObject({
    do: z.literal('forecast'),
    map: DataMap,
    run: PastRun,
    // How its version did in each window that it learned, from `TrainResult`
    windows: z.array(WindowTested.pick({ days: true, dates: true })).max(4),
  })
  .meta({ id: 'ForecastRequest' });
export type ForecastRequest = z.infer<typeof ForecastRequest>;
const money = z.number().min(0);
export const ForecastResult = z
  .strictObject({
    // What has to be there first. Then everything below is empty
    missing: z.enum(['dates', 'money', 'windows', 'records']).nullable(),
    total: money,
    // Today and each month after it, as far as the version can see and six at most
    months: z
      .array(z.strictObject({ month: count, expected: money, low: money, high: money, lost: money, leaving: money }))
      .max(7),
    // How far past forecasts of the longest window missed by more than luck, as a share
    miss: z.number().min(0),
    records: count,
    // Active, but nothing above zero says what they pay
    no_money: count,
    // One record that brings in 30% of the money or more, and what to expect from all the others by the last month. It
    // either stays or leaves, so the range above is too narrow. Whoever shows this adds its money for the case that it stays
    large: z
      .strictObject({
        record_id: z.string(),
        money,
        chance: Chance,
        others: z.strictObject({ expected: money, low: money, high: money }),
        // The one that brings in as much of what the others pay, so that these figures too are averages over staying and leaving
        second: z.string().nullable(),
      })
      .nullable(),
    // The ones that move it most, over all the months
    movers: z.array(z.strictObject({ record_id: z.string(), money, chance: Chance, loss: money })).max(100),
    // By who looks after them. Empty when nobody is named
    owners: z.array(z.strictObject({ owner: z.string().nullable(), records: count, money, loss: money })).max(200),
  })
  .meta({ id: 'ForecastResult' });
export type ForecastResult = z.infer<typeof ForecastResult>;

/** Whether contact was followed by more staying (FR-145, FR-146). */
export const ImpactRequest = z
  .strictObject({
    do: z.literal('impact'),
    // With copies of the main table from all of the time of the contacts, spread evenly when there are too many of them
    prepared: Prepared,
    runs: z.array(PastRun).max(400),
    // Finished ones only
    contacts: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(60),
          record_id: z.string().min(1).max(200),
          at: Day,
          kind: z.string().min(1).max(60),
        }),
      )
      .max(20_000),
  })
  .meta({ id: 'ImpactRequest' });
export type ImpactRequest = z.infer<typeof ImpactRequest>;
const effect = {
  contacts: count,
  left: count,
  // Shares who left. Null when nothing could be compared
  contacted: Chance.nullable(),
  similar: Chance.nullable(),
  // The average chance before the contact, on both sides
  before: Chance.nullable(),
  similar_before: Chance.nullable(),
  // Fewer leaving, as a share, and where the truth should be 19 times in 20. For the kinds that is all of them together,
  // so each of them has a wider range than it would have alone. Somebody who looks every month will see luck give an answer
  // sooner or later, so nothing should be announced before two months in a row say the same
  difference: z.number().nullable(),
  low: z.number().nullable(),
  high: z.number().nullable(),
  answer: z.enum(['more_staying', 'more_leaving', 'no_clear_difference', 'too_early']),
};
export const ImpactResult = z
  .strictObject({
    all: z.strictObject(effect).meta({ id: 'Effect' }),
    kinds: z.array(z.strictObject({ kind: z.string(), ...effect }).meta({ id: 'EffectOfKind' })).max(100),
    // The average monthly fee of the ones compared
    money: money.nullable(),
    // Contacts that could not be used, by reason
    not_used: z.strictObject({
      early: count,
      repeated: count,
      not_scored: count,
      already_left: count,
      // Two weeks after the contact people may already have known that they would leave
      leaving: count,
      // From before the oldest copy given, so nobody can say who was known to be leaving then
      no_copy: count,
      gone_from_data: count,
      alone: count,
    }),
    compared: z
      .array(
        z.strictObject({
          id: z.string(),
          chance: Chance,
          left: z.boolean(),
          similar: z.int().min(1),
          similar_left: count,
        }),
      )
      .max(20_000),
  })
  .meta({ id: 'ImpactResult' });
export type ImpactResult = z.infer<typeof ImpactResult>;
