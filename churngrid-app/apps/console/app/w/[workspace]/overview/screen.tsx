'use client';
import { can, capital, chanceOf, percent, pounds, SETUP, short, whoCan } from '@churngrid/contract';
import { Badge, Card, Empty, Figures, Head, LineChart, Message, Segmented, Squares, Table } from '@churngrid/ui';
import { Branch, Calendar, CircleCheck, Database, Tasks, TriangleAlert } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { type ActionsPage, useWhyNot } from '../../../../lib/actions.tsx';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, type Refused } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import type { MapPage } from '../../../../lib/map.ts';

import {
  breaksIn,
  ClientLink,
  daysOf,
  HeatKey,
  heatOf,
  mainReasons,
  NobodyActive,
  type OverviewPage,
  ScoreEveryone,
  ScoringNow,
  Untested,
  useClientLink,
} from '../../../../lib/scores.tsx';
import { STEPS } from '../../../../lib/setup.tsx';
import { many, number, type SourceRow } from '../../../../lib/sources.ts';
import { ago, day } from '../../../../lib/time.ts';

export function Screen() {
  const { workspace, to } = useHere();
  const at = useAt();
  const { page, problem, busy, doing } = useLive<OverviewPage>(useOf()('overview'));
  const acts = useOf()('actions');
  const [sources, setSources] = useState<SourceRow[] | 'unknown'>();
  const [overdue, setOverdue] = useState(0);
  useEffect(() => {
    ask<{ sources: SourceRow[] }>(`${at}/sources`).then(
      (found) => setSources(found.sources),
      () => setSources('unknown'),
    );
    // Nothing is said when it cannot be read. The page for actions says it
    ask<ActionsPage>(acts).then(
      (found) => setOverdue(found.all.overdue),
      () => {},
    );
  }, [at, acts]);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { run, goal, live } = page;
  const { question } = goal;
  if (!run)
    return (
      <>
        <Head title="Overview">{workspace.about || question.name}</Head>
        {problem && <Message tone="bad">{problem}</Message>}
        <ScoringNow {...{ page, doing }} />
        {live === null && <NextStep newer={page.newer} />}
        {live !== null && !page.working && (
          <Card>
            <Empty
              icon={Branch}
              title="Nobody has been scored yet"
              actions={<ScoreEveryone {...{ page, busy, doing }} primary />}
            >
              Version {live} is live. Once everyone is scored, this page shows who to contact first.
            </Empty>
          </Card>
        )}
        {live !== null && <Attention {...{ page, sources, overdue }} />}
        {live === null && <Renewals page={page} />}
      </>
    );
  return (
    <>
      <Head
        title={`${run.high ? many(run.high, question.noun, question.nouns) : `No ${question.nouns}`} ${run.high === 1 ? 'is' : 'are'} at high risk`}
        actions={<ScoreEveryone {...{ page, busy, doing }} />}
      >
        {question.name}. Scored {ago(run.at)} by <Link href={to(`versions/${run.version}`)}>version {run.version}</Link>
        , from data copied on {day(run.copied)}.
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <ScoringNow {...{ page, doing }} />
      {run.records > 0 && <Untested by={[run]} question={question} />}
      {run.records === 0 ? (
        <NobodyActive page={page} />
      ) : (
        <>
          <Numbers page={page} />
          <div className="cols main-side side-first">
            <First page={page} />
            <Everyone page={page} />
          </div>
        </>
      )}
      <div className="cols">
        <Attention {...{ page, sources, overdue }} />
        <Trend page={page} />
      </div>
    </>
  );
}

function Numbers({ page: { run, before, bands, test, goal } }: { page: OverviewPage }) {
  if (!run) return null;
  const { question } = goal;
  const by = before && run.high - before.high;
  return (
    <Figures
      items={[
        {
          name: 'Value at risk',
          value: run.value === null ? 'Not known' : short(run.value),
          note:
            run.value === null
              ? 'No amounts are known'
              : run.unvalued > 0
                ? `Without ${many(run.unvalued, question.noun, question.nouns)} whose amount is not known`
                : 'Each chance × what they pay over the contract, added up',
        },
        {
          name: 'High risk',
          value: number(run.high),
          note:
            before && by !== null
              ? `${by === 0 ? 'The same as' : `${number(Math.abs(by))} ${by > 0 ? 'more' : 'fewer'} than`} on ${day(before.day)}`
              : `A chance of ${percent(bands.high)} or more to ${question.will} within ${run.horizon} days`,
        },
        {
          name: `${capital(question.nouns)} scored`,
          value: number(run.records),
          note: `${number(run.medium)} at medium risk`,
        },
        ...(test
          ? [
              {
                name: `How good is version ${run.version}?`,
                value: `${number(test.tenth.found)} of ${number(test.tenth.rows)}`,
                note: (
                  <>
                    In its test, so many of its riskiest tenth really {question.past}. By chance:{' '}
                    {number(test.tenth.by_chance)}. {test.low_confidence && <Badge tone="warn">Low confidence</Badge>}
                  </>
                ),
              },
            ]
          : []),
      ]}
    />
  );
}

const ORDERS = [
  { value: 'chance', label: 'Chance' },
  { value: 'value', label: 'Value at risk' },
  { value: 'owner', label: 'Account manager' },
];
function Everyone({ page }: { page: OverviewPage }) {
  const { to } = useHere();
  const { squares, bands, run, goal } = page;
  const { noun, nouns, will } = goal.question;
  const [order, setOrder] = useState('chance');
  const router = useRouter();
  const linkTo = useClientLink();
  const owners = [...new Set(squares.map((s) => s.owner))].sort((a, b) =>
    a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en-GB'),
  );
  // They come by rank, which is by value
  const sorted = order === 'value' ? squares : [...squares].sort((a, b) => b.chance - a.chance);
  const draw = (some: typeof squares, label: string) => (
    <Squares
      label={label}
      onOpen={(id) => router.push(linkTo(id))}
      items={some.map((s) => ({
        id: s.id,
        name: s.name,
        heat: heatOf(s.chance, bands),
        lines: [
          `${chanceOf(s.chance, bands)} chance to ${will}, ${s.band} risk`,
          ...(s.most ? [`Mostly: ${s.most}`] : []),
          ...(s.value === null ? [] : [`${pounds(s.value)} at risk`]),
          ...(s.owner ? [`Looked after by ${s.owner}`] : []),
        ],
      }))}
    />
  );
  const more = (run?.records ?? 0) - squares.length;
  return (
    <Card
      title={`Every active ${noun}`}
      about={`One square each. Point at one, tap it or go to it with the arrow keys to see who it is, and select it to open the ${noun}.`}
      actions={
        <Segmented
          label="Order by"
          value={order}
          onChange={setOrder}
          options={ORDERS.filter(
            (o) => (o.value !== 'owner' || owners.length > 1) && (o.value !== 'value' || run?.value !== null),
          )}
        />
      }
    >
      <div className="stack">
        {order === 'owner' && owners.length > 1
          ? owners.map((owner) => {
              const theirs = sorted.filter((s) => s.owner === owner);
              const high = theirs.filter((s) => s.band === 'high').length;
              return (
                <div key={owner ?? ''} className="stack sm">
                  <p className="small">
                    <strong>{owner ?? 'No account manager'}</strong>{' '}
                    <span className="muted">
                      {number(theirs.length)}, {number(high)} at high risk
                    </span>
                  </p>
                  {draw(
                    theirs,
                    owner === null ? `${capital(nouns)} without an account manager` : `${capital(nouns)} of ${owner}`,
                  )}
                </div>
              );
            })
          : draw(sorted, `Every active ${noun}`)}
        <HeatKey bands={bands} />
        {more > 0 && (
          <p className="muted small">
            These are the {number(squares.length)} with the most at risk. {many(more, 'other is', 'others are')} in the{' '}
            <Link href={to('clients')}>list of {nouns}</Link>.
          </p>
        )}
      </div>
    </Card>
  );
}

function First({ page }: { page: OverviewPage }) {
  const { to } = useHere();
  const { run, bands } = page;
  return (
    <Card
      title="Contact first"
      about={
        run?.high === 0
          ? `Nobody is at high risk. These have the ${run.value === null ? 'highest chance' : 'most to lose'}.`
          : run?.value === null
            ? 'Ranked by chance, because no amounts are known.'
            : 'Ranked by value at risk, not by chance alone.'
      }
      actions={<Link href={to('clients')}>See all {page.goal.question.nouns}</Link>}
      flush
    >
      <ul className="list">
        {page.first.map((c) => (
          <li key={c.id}>
            <div className="grow">
              <ClientLink id={c.id}>{c.name}</ClientLink>
              <div className="muted small">{mainReasons(c.reasons)}</div>
            </div>
            <div className="right small">
              <strong className="num nowrap">
                {c.value === null ? `${chanceOf(c.chance, bands)} chance` : `${pounds(c.value)} at risk`}
              </strong>
              {c.value !== null && <div className="muted nowrap">{chanceOf(c.chance, bands)} chance</div>}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Attention(props: { page: OverviewPage; sources: SourceRow[] | 'unknown' | undefined; overdue: number }) {
  const { page, sources, overdue } = props;
  const whyNot = useWhyNot();
  const { to } = useHere();
  const them = overdue === 1 ? 'it' : 'them';
  const all = [
    ...(Array.isArray(sources) ? sources : [])
      .filter((s) => s.status === 'failed' || s.status === 'changed')
      .map((s) => ({
        icon: TriangleAlert,
        title: s.status === 'failed' ? `${s.name} could not be copied` : `${s.name} has changed shape`,
        text: 'Scores use the last good copy until this is settled.',
        to: to(`sources/${s.id}`),
        go: 'Look at it',
      })),
    ...(page.newer
      ? [
          {
            icon: Branch,
            title: `Version ${page.newer} is ready to check`,
            text: `Version ${page.live} is live until you replace it.`,
            to: to(`versions/${page.newer}`),
            go: 'Check it',
          },
        ]
      : []),
    ...(overdue > 0
      ? [
          {
            icon: Tasks,
            title: `${many(overdue, 'action is', 'actions are')} overdue`,
            text: whyNot
              ? `${overdue === 1 ? 'Its owner' : 'Their owners'} can finish ${them}, or give ${them} a new day.`
              : `Finish ${them}, or give ${them} a new day.`,
            to: to('actions'),
            go: 'See the actions',
          },
        ]
      : []),
  ];
  if (page.scoring.problem)
    all.unshift({
      icon: TriangleAlert,
      title: 'The last scoring run did not finish',
      text: page.run ? 'The scores are from the run before it.' : 'Nobody has a score yet.',
      to: to('runs'),
      go: 'See the runs',
    });
  if (!page.run && all.length === 0) return null;
  return (
    <Card title="Needs attention" flush>
      {all.length === 0 && sources === undefined ? (
        <Moment />
      ) : all.length === 0 && sources === 'unknown' ? (
        <Empty icon={TriangleAlert} title="Not known now">
          The state of your sources could not be read. Open this page again in a moment.
        </Empty>
      ) : all.length === 0 ? (
        <Empty icon={CircleCheck} title="All clear">
          Nothing needs a person right now.
        </Empty>
      ) : (
        <ul className="list">
          {all.map(({ icon: Icon, ...a }) => (
            <li key={a.title}>
              <Icon className="ic" />
              <div className="grow">
                <strong>{a.title}</strong>
                <div className="muted small">{a.text}</div>
              </div>
              <Link className="btn sm" href={a.to}>
                {a.go}
                <span className="sr">: {a.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Trend({ page: { trend, goal } }: { page: OverviewPage }) {
  const breaks = breaksIn(trend);
  return (
    <Card
      title="High risk over time"
      about={
        breaks.length > 0
          ? 'The last run of each day. The line begins again with each new version, because two versions cannot be compared.'
          : 'The last run of each day.'
      }
    >
      {trend.length > 1 ? (
        <LineChart
          label={`Share of ${goal.question.nouns} at high risk on each day`}
          along={daysOf(trend)}
          alongName="Day"
          series={[
            {
              name: `Share of ${goal.question.nouns} at high risk`,
              colour: 'c1',
              values: trend.map((t) => t.high / Math.max(1, t.records)),
              breaks,
            },
          ]}
          write={(v) => percent(v, v < 0.1 ? 1 : 0)}
          height={210}
        />
      ) : (
        <Empty icon={Calendar} title="One day so far">
          Everyone is scored at least once a day. The line begins on the second day.
        </Empty>
      )}
    </Card>
  );
}

/** A plain list while there is no version (8.1). */
function Renewals({ page: { renewals, undated, goal } }: { page: OverviewPage }) {
  const { to } = useHere();
  const { noun, nouns } = goal.question;
  if (undated)
    return (
      <Message tone="info">
        To see here which {nouns} renew next, choose the columns for the start and the length of the contract in the{' '}
        <Link href={to('map')}>data map</Link>.
      </Message>
    );
  if (!renewals) return null;
  return (
    <Card
      title={renewals.length > 0 ? `Next ${renewals.length} to renew` : 'Next to renew'}
      about="A plain list while no version is live. It is not a prediction."
      flush
    >
      {renewals.length === 0 ? (
        <Empty icon={Calendar} title="No renewal dates">
          No active {noun} has both a start date and a contract length.
        </Empty>
      ) : (
        <Table
          label="Next to renew"
          rows={renewals}
          rowKey={(r) => r.id}
          columns={[
            { title: capital(noun), cell: (r) => r.name },
            { title: 'Renews', cell: (r) => day(r.day) },
            { title: 'Amount a month', number: true, cell: (r) => (r.money === null ? 'Not known' : pounds(r.money)) },
          ]}
        />
      )}
    </Card>
  );
}

/** What can be done next, until there is a version to score with. */
function NextStep({ newer }: { newer: number | null }) {
  const { to, goal, organisation } = useHere();
  const may = can(organisation.role, 'build');
  const at = useAt();
  const map = useOf()('map');
  const [found, setFound] = useState<{ sources: SourceRow[]; copied: boolean; mapped: boolean }>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    Promise.all([ask<{ sources: SourceRow[] }>(`${at}/sources`), ask<MapPage>(map)]).then(
      ([{ sources }, { version, tables }]) =>
        setFound({ sources, copied: tables.length > 0, mapped: Boolean(version) }),
      (e: Refused) => setProblem(e.message),
    );
  }, [at, map]);
  // Whoever went another way than the guide is further than it knows
  const guided = goal.setup === 'purpose' && (newer || found?.mapped) ? null : goal.setup;
  const next = guided
    ? {
        title: 'Finish setting up',
        text: `This question is at step ${SETUP.indexOf(guided) + 1} of ${SETUP.length}, ${STEPS[guided].title}. ${may ? 'You can stop and come back at any time.' : whoCan('build')}`,
        to: 'setup',
        go: may ? 'Carry on with setup' : 'See the setup',
      }
    : newer
      ? {
          title: `Version ${newer} is ready to check`,
          text: 'Look at how well it did in its test. Once you put it live, everyone is scored and this page shows who to contact first.',
          to: `versions/${newer}`,
          go: `Check version ${newer}`,
        }
      : found?.mapped
        ? {
            title: 'Your columns are mapped',
            text: 'ChurnGrid can now check whether there is enough to learn from, and train a version. Once you put one live, everyone is scored and this page shows who to contact first.',
            to: 'train',
            go: 'Go to training',
          }
        : found?.sources.length && !found.copied
          ? {
              title: 'Nothing has been copied yet',
              text: 'Once the first copy of your source has been made, you can say what each column means.',
              to: 'sources',
              go: 'See your sources',
            }
          : found?.sources.length
            ? {
                title: 'Your data is here',
                text: 'The next step is to say what each column means, in the data map.',
                to: 'map',
                go: 'Open the data map',
              }
            : {
                title: 'No data yet',
                text: `Start with a database, a spreadsheet or an export that has one row for each ${goal.question.noun}.`,
                to: 'sources',
                go: 'Add a source',
              };
  if (problem) return <Message tone="bad">{problem}</Message>;
  if (!found) return <Moment />;
  return (
    <Card>
      <Empty
        icon={Database}
        title={next.title}
        actions={
          <Link className="btn primary" href={to(next.to)}>
            {next.go}
          </Link>
        }
      >
        {next.text}
      </Empty>
    </Card>
  );
}
