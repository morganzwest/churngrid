'use client';
import { capital, percent, pounds, type Question, short, sure } from '@churngrid/contract';
import { addDays, Bars, Card, Empty, Figures, Head, LineChart, Message, Table } from '@churngrid/ui';
import { Growth } from '@churngrid/ui/icons';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useEnded, useLive } from '../../../../lib/live.ts';
import { ClientLink, Untested } from '../../../../lib/scores.tsx';
import { many, number } from '../../../../lib/sources.ts';
import { day, shortDay } from '../../../../lib/time.ts';
import { type Forecast, type ForecastPage, LookState, NoVersion } from '../../../../lib/watching.tsx';

const TITLE = 'Revenue forecast';
/** What is expected is often within a few per cent of today, and has to look different. */
const near = (amount: number) => short(amount, 4);
export function Screen() {
  const { page, problem } = useLive<ForecastPage>(useOf()('forecast'));
  useEnded(Boolean(page?.look.working), !page?.look.problem && 'The forecast is ready');
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { look, live, goal, tested } = page;
  const { question } = goal;
  const said = look.said;
  if (live === null)
    return (
      <>
        <Head title={TITLE} />
        <NoVersion>
          Once one is, the forecast adds up what every {question.noun} pays and how likely each is to {question.will}.
        </NoVersion>
      </>
    );
  const months = (said?.result.months.length ?? 1) - 1;
  return (
    <>
      <Head title={TITLE}>
        {said && months > 0
          ? `What today’s ${question.nouns} are likely to pay over the next ${many(months, 'month')}, if nothing is done differently. Worked out on ${day(said.day)}.`
          : `What today’s ${question.nouns} are likely to pay in the months to come.`}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <LookState {...{ look, live }} what="the forecast" />
      {said &&
        (said.result.missing ? (
          <Missing {...{ question }} what={said.result.missing} version={said.version} />
        ) : (
          <>
            <Untested by={[said]} question={question} />
            <Found {...{ question, tested, months }} from={said.day} result={said.result} />
          </>
        ))}
    </>
  );
}

function Missing(props: { question: Question; what: NonNullable<Forecast['missing']>; version: number }) {
  const { to } = useHere();
  const { noun, nouns, past } = props.question;
  const all: Record<typeof props.what, [string, string, string, string]> = {
    dates: [
      'This question has no forecast',
      `A forecast needs the days on which ${nouns} ${past}. The live version learned from a column that only says yes or no. Choose a date column in the data map, train again, and put the new version live.`,
      'map',
      'Open the data map',
    ],
    money: [
      `The live version does not know what each ${noun} pays`,
      'Choose the column with the monthly amount in the data map, train again, and put the new version live.',
      'map',
      'Open the data map',
    ],
    windows: [
      'This version cannot look ahead',
      `Version ${props.version} had too few ${nouns} that ${past} to learn about any time other than the next ${props.question.horizon} days. Add older records, train again, and put the new version live.`,
      'train',
      'Go to training',
    ],
    records: [
      'There is nothing to add up',
      `No active ${noun} has both a score and a monthly amount above zero.`,
      'clients',
      `See ${nouns}`,
    ],
  };
  const [title, text, page, go] = all[props.what];
  return (
    <Card>
      <Empty
        icon={Growth}
        title={title}
        actions={
          <Link className="btn primary" href={to(page)}>
            {go}
          </Link>
        }
      >
        {text}
      </Empty>
    </Card>
  );
}

const between = ({ low, high }: { low: number; high: number }, more = 0) =>
  `${near(low + more)} to ${near(high + more)}`;
function Found(props: {
  question: Question;
  result: Forecast;
  tested: ForecastPage['tested'];
  from: string;
  months: number;
}) {
  const { question, result, tested, from, months } = props;
  const { noun, nouns, will } = question;
  const { total, large, movers, owners } = result;
  const end = result.months.at(-1);
  if (!end) return null;
  const ahead = `in ${many(months, 'month')}`;
  return (
    <>
      {large && (
        <Message
          tone="warn"
          title={
            <>
              <ClientLink id={large.record}>{large.name}</ClientLink> brings in {percent(large.money / total)} of the
              money.
            </>
          }
          below={
            <Figures
              items={[
                {
                  name: `If it does not happen, ${ahead}`,
                  value: near(large.others.expected + large.money),
                  note: `Likely ${between(large.others, large.money)}`,
                },
                {
                  name: `If it happens, ${ahead}`,
                  value: near(large.others.expected),
                  note: `Likely ${between(large.others)}`,
                },
              ]}
            />
          }
        >
          Much depends on whether this {noun} will {will}, so the likely range below is too narrow. The chance of that{' '}
          {ahead} is {sure(large.chance).toLowerCase()}. Plan for both of these instead.
          {large.second && (
            <>
              {' '}
              <ClientLink id={large.second.record}>{large.second.name}</ClientLink> brings in much of the rest, so even
              these two figures can be far out.
            </>
          )}
        </Message>
      )}
      <Figures
        items={[
          { name: 'Monthly revenue today', value: near(total), note: many(result.records, noun, nouns) },
          { name: `Expected ${ahead}`, value: near(end.expected), note: `${percent(end.lost / total, 1)} lower` },
          {
            name: 'Likely range',
            value: between(end),
            note: large ? 'Too narrow here, as said above' : 'Should hold 8 times in 10',
          },
          {
            name: `Expected to ${will}`,
            value: number(Math.round(end.leaving)),
            note: `${pounds(end.lost)} a month between them`,
          },
        ]}
      />
      <Card title={`Monthly revenue from today’s ${nouns}`}>
        <LineChart
          label={`Expected monthly revenue, from ${pounds(total)} today to ${pounds(end.expected)} ${ahead}`}
          along={result.months.map((_, i) => dayAfter(from, i))}
          alongName="Every 30 days from today"
          series={[{ name: 'Expected', colour: 'c1', values: result.months.map((m) => m.expected) }]}
          range={{
            name: 'Likely range',
            low: result.months.map((m) => m.low),
            high: result.months.map((m) => m.high),
          }}
          write={near}
          height={260}
          close
        />
      </Card>
      <div className="cols">
        <Card
          title={`${capital(nouns)} that move it most`}
          about="Looking after these protects the most revenue."
          flush
        >
          <Table
            label={`${capital(nouns)} by expected loss`}
            dense
            rows={movers.slice(0, 7)}
            rowKey={(m) => m.record}
            columns={[
              { title: capital(noun), cell: (m) => <ClientLink id={m.record}>{m.name}</ClientLink> },
              { title: 'A month', number: true, cell: (m) => pounds(m.money) },
              { title: `Chance to ${will} ${ahead}`, number: true, cell: (m) => sure(m.chance) },
              { title: 'Expected loss a month', number: true, cell: (m) => pounds(m.loss) },
            ]}
          />
        </Card>
        {owners.length > 0 && (
          <Card
            title="Where the loss would come from"
            about={`Expected monthly revenue lost ${ahead}, by account manager.`}
          >
            <Bars
              items={owners.slice(0, 8).map((o) => ({ name: o.owner ?? 'No account manager', value: o.loss }))}
              write={pounds}
            />
            <p className="hint">
              What each pays × the chance, added up. It is the average outcome, and not a list of which {nouns} will{' '}
              {will}.
              {owners.length > 8 &&
                ` ${many(owners.length - 8, 'more account manager has', 'more account managers have')} less to lose.`}
            </p>
          </Card>
        )}
      </div>
      <div className="cols">
        {tested && tested.dates.length > 0 && <Tested {...{ tested, question }} miss={result.miss} />}
        <Card title="What it leaves out">
          <ul className="list">
            {(
              [
                [`New ${nouns}`, 'Only the ones of today are counted.'],
                ['Other prices', 'All are counted at what they pay today. Early renewals are not in it either.'],
                ['What you do about it', 'Actions that work make the result better than this.'],
                ...(result.no_money > 0
                  ? [
                      [
                        many(result.no_money, noun, nouns),
                        'With a score, and no monthly amount above zero in the data.',
                      ],
                    ]
                  : []),
              ] as [string, ReactNode][]
            ).map(([title, text]) => (
              <li key={title}>
                <div className="grow">
                  <strong>{title}</strong>
                  <div className="muted small">{text}</div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
const dayAfter = (from: string, months: number) => shortDay(addDays(from, 30 * months));

/** As in the engine: the range allows for this much, however well a version did. */
const LEAST_MISS = 0.1;
function Tested(props: { tested: NonNullable<ForecastPage['tested']>; question: Question; miss: number }) {
  const { tested, question, miss } = props;
  const { nouns, past, will } = question;
  const expected = tested.dates.reduce((sum, d) => sum + d.expected, 0);
  const left = tested.dates.reduce((sum, d) => sum + d.left, 0);
  const off = left > 0 ? expected / left - 1 : 0;
  return (
    <Card
      title="How close would it have been?"
      about={`The same version asked on past days about the next ${tested.days} days, in months that it had not learned from.`}
      flush
    >
      <Table
        label="Past days tested"
        dense
        rows={tested.dates}
        rowKey={(d) => d.as_of}
        columns={[
          { title: 'Asked on', cell: (d) => day(d.as_of) },
          { title: capital(nouns), number: true, cell: (d) => number(d.rows) },
          { title: `Expected to ${will}`, number: true, cell: (d) => number(Math.round(d.expected)) },
          { title: `Really ${past}`, number: true, cell: (d) => number(d.left) },
        ]}
      />
      <p className="hint inset">
        {left === 0
          ? `None of these ${nouns} ${past}. About ${many(Math.round(expected), 'was expected', 'were expected')}.`
          : Math.abs(off) < 0.1
            ? 'Close on average.'
            : `It expected about ${percent(Math.abs(off))} ${off > 0 ? 'more' : 'fewer'} than there were.`}{' '}
        {miss > LEAST_MISS && 'The likely range is wider because of these misses.'}
      </p>
    </Card>
  );
}
