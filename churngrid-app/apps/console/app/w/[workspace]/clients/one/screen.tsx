'use client';
import { can, capital, chanceOf, factValue, percent, pounds, short } from '@churngrid/contract';
import {
  Button,
  Card,
  Empty,
  Figures,
  Head,
  KeyValues,
  LineChart,
  Message,
  Pager,
  Reasons,
  Table,
  Tabs,
} from '@churngrid/ui';
import { CircleCheck, History, Link as LinkIcon, Tasks } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { type ActionsPage, ActionTable, NewAction, useWhyNot } from '../../../../../lib/actions.tsx';
import { Moment } from '../../../../../lib/frame.tsx';
import { useOf } from '../../../../../lib/goals.tsx';
import { useHere } from '../../../../../lib/inside.tsx';
import { useLive } from '../../../../../lib/live.ts';
import {
  AllOrTop,
  BandBadge,
  breaksIn,
  type ClientPage,
  type ClientRows,
  daysOf,
  listed,
  Pushes,
  Untested,
} from '../../../../../lib/scores.tsx';
import { many, number } from '../../../../../lib/sources.ts';
import { day, moment } from '../../../../../lib/time.ts';
import { Timeline } from './timeline.tsx';

/** The ID is in the query, because an ID may hold a slash. */
export function Screen() {
  return (
    <Suspense fallback={<Moment />}>
      <Client />
    </Suspense>
  );
}

function Client() {
  const { organisation, to, goal: open } = useHere();
  const asked = open.question;
  const id = useSearchParams().get('id') ?? '';
  const of = useOf();
  const { page, problem } = useLive<ClientPage>(of('clients/one', { record: id }));
  const [shown, setShown] = useState(0);
  const actions = useLive<ActionsPage>(of('actions', { show: 'all', page: String(shown), record: id }));
  const [tab, setTab] = useState('why');
  const [adding, setAdding] = useState(false);
  const why = useWhyNot();
  const back = to(`clients${listed.goal === open.id ? listed.query : ''}`);
  if (!page)
    return problem ? (
      <>
        <Head title={id || `No ${asked.noun}`} above={<Link href={back}>{capital(asked.nouns)}</Link>} />
        <Message tone="bad">{problem}</Message>
      </>
    ) : (
      <Moment />
    );
  const { client, by, goal, run, bands } = page;
  const { question } = goal;
  const old = run && run.id !== by.id;
  const score = to(`score?id=${encodeURIComponent(client.id)}`);
  return (
    <>
      <Head
        title={client.name}
        above={<Link href={back}>{capital(question.nouns)}</Link>}
        actions={
          <>
            {!old && page.live !== null && (
              <>
                <Link className="btn" href={`${score}&tab=whatif`}>
                  Try a what-if
                </Link>
                <Link className="btn" href={score}>
                  Score this {question.noun}
                </Link>
              </>
            )}
            {can(organisation.role, 'privacy') && (
              <Link className="btn" href={to(`privacy?record=${encodeURIComponent(client.id)}`)}>
                Export or erase
              </Link>
            )}
            <Button kind="primary" why={why} onClick={() => setAdding(true)}>
              Create an action
            </Button>
          </>
        }
      >
        {[client.id === client.name ? '' : client.id, client.owner && `Looked after by ${client.owner}`]
          .filter(Boolean)
          .join('. ')}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      {old && (
        <Message tone="info" title={`Not in the scoring run of ${moment(run.at)}.`}>
          Only active {question.nouns} are scored. This may be one of the {question.nouns} that {question.past}, or it
          is not in the source any more. This is the last score, from {moment(by.at)}.
        </Message>
      )}
      <Untested by={[by]} question={question} />
      <Figures
        items={[
          {
            name: `Chance to ${question.will} within ${by.horizon} days`,
            value: chanceOf(client.chance, bands),
            note: <BandBadge band={client.band} />,
          },
          {
            name: 'Value at risk',
            value: client.value === null ? 'Not known' : short(client.value),
            note: [
              client.money === null
                ? ''
                : `${percent(client.chance, 1)} × ${pounds(client.money)} × ${many(client.term || question.value_months, 'month')}`,
              `Number ${number(client.rank)} of ${number(by.records)}`,
            ]
              .filter(Boolean)
              .join('. '),
          },
          {
            name: 'Amount a month',
            value: client.money === null ? 'Not known' : pounds(client.money),
            note: client.term ? `${many(client.term, 'month')} of contract` : 'The length of the contract is not known',
          },
          {
            name: 'Scored by',
            value: `Version ${by.version}`,
            note: (
              <>
                On {day(by.day)}, from data copied on {day(by.copied)}.{' '}
                <Link href={to(`history?${new URLSearchParams({ run: by.id, record: client.id })}`)}>
                  Where it came from
                </Link>
              </>
            ),
          },
        ]}
      />
      <Tabs
        label={client.name}
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'why', title: 'Why', content: <Why page={page} /> },
          { id: 'timeline', title: 'Timeline', content: <Timeline {...{ id, question, bands }} /> },
          { id: 'facts', title: 'Source data', content: <Rows id={id} noun={question.noun} show="main" /> },
          { id: 'rows', title: 'Related rows', content: <Rows id={id} noun={question.noun} show="tables" /> },
          {
            id: 'actions',
            title: actions.page ? `Actions (${number(actions.page.found)})` : 'Actions',
            content: <TheirActions live={actions} noun={question.noun} shown={shown} onPage={setShown} />,
          },
        ]}
      />
      {adding && (
        <NewAction
          whom={[{ id: client.id, name: client.name }]}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            setTab('actions');
            actions.doing('', async () => {});
          }}
        />
      )}
    </>
  );
}

function TheirActions(props: {
  live: ReturnType<typeof useLive<ActionsPage>>;
  noun: string;
  shown: number;
  onPage: (page: number) => void;
}) {
  const { page, problem, busy, doing } = props.live;
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  return (
    <Card flush>
      {problem && <Message tone="bad">{problem}</Message>}
      {page.actions.length === 0 ? (
        <Empty icon={Tasks} title="Nothing planned">
          No action has been created for this {props.noun}.
        </Empty>
      ) : (
        <>
          <ActionTable {...{ page, busy, doing }} days="Due or done" />
          <Pager page={props.shown} size={page.size} total={page.found} onPage={props.onPage} />
        </>
      )}
    </Card>
  );
}

function Why({ page }: { page: ClientPage }) {
  const { client, by, goal, past, bands } = page;
  const { question } = goal;
  const [all, setAll] = useState(false);
  const breaks = breaksIn(past);
  return (
    <div className="stack">
      <div className="cols">
        <Card
          title={`Why ${chanceOf(client.chance, bands)}`}
          about="How far each fact pushes this score up or down, in points out of 100."
          actions={<AllOrTop count={client.reasons.length} all={all} onChange={setAll} />}
        >
          <Pushes of={client} noun={question.noun} all={all} />
        </Card>
        <div className="stack">
          <Changed page={page} />
          {client.chances.length > 1 && (
            <Card title="When" about={`The chance to ${question.will} within so many days of ${day(by.day)}.`}>
              <KeyValues items={client.chances.map((c) => [`Within ${c.days} days`, chanceOf(c.chance, bands)])} />
            </Card>
          )}
        </div>
      </div>
      {past.length > 1 && (
        <Card
          title="Chance over time"
          about={`Each point used only what was known on that day. High risk begins at ${percent(bands.high)}.${
            breaks.length > 0 ? ' The line begins again with each new version, because two cannot be compared.' : ''
          }`}
        >
          <LineChart
            label={`Chance to ${question.will} on each day`}
            along={daysOf(past)}
            alongName="Day"
            series={[{ name: `Chance to ${question.will}`, colour: 'c1', values: past.map((p) => p.chance), breaks }]}
            write={(v) => percent(v, v < 0.1 ? 1 : 0)}
            height={210}
          />
        </Card>
      )}
    </div>
  );
}

function Changed({ page: { client, by, changed, other, bands } }: { page: ClientPage }) {
  const now = chanceOf(client.chance, bands);
  const went = (from: number) => {
    const then = chanceOf(from, bands);
    return then === now ? `The chance is still ${now}` : `The chance went from ${then} to ${now}`;
  };
  if (other)
    return (
      <Card title="What changed">
        <p>
          The score before this one came from version {other.version} and this one from version {by.version}, so the
          reasons cannot be compared fairly. {went(other.chance)}, and part of any change may be the new version.
        </p>
      </Card>
    );
  if (!changed)
    return (
      <Card title="What changed">
        <Empty icon={History} title="First score">
          Changes show here once there is a score from another day.
        </Empty>
      </Card>
    );
  return (
    <Card
      title={`What changed since ${day(changed.day)}`}
      about={`${went(changed.chance)}. Each fact shows how many points its push has moved.`}
    >
      {changed.facts.length === 0 ? (
        <Empty icon={CircleCheck} title="Nothing moved">
          No fact moved the score by as much as a tenth of a point.
        </Empty>
      ) : (
        <Reasons
          items={changed.facts.map((f) => {
            const [from, to] = [factValue(f, f.from), factValue(f, f.to)];
            return {
              name: f.label,
              value: from === to ? `${to}, unchanged` : `from ${from} to ${to}`,
              points: f.points,
            };
          })}
        />
      )}
    </Card>
  );
}

const USES: Record<string, string> = {
  use: 'Yes',
  role: 'Yes, as the data map says',
  show: 'No, only shown',
  after: 'No, only known afterwards',
  overwritten: 'No, it gets overwritten',
  outcome: 'No, it is what the model predicts',
};
function written(value: ClientRows['main'][number]['value']) {
  if (value === null || value === '') return <span className="muted">Blank</span>;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  // A number may be an ID, so it stays as it is
  return /^\d{4}-\d\d-\d\d$/.test(String(value)) ? day(String(value)) : String(value);
}

/** Read only when somebody looks at it. */
function Rows({ id, noun, show }: { id: string; noun: string; show: 'main' | 'tables' }) {
  const { to } = useHere();
  const { page, problem } = useLive<ClientRows>(useOf()('clients/rows', { record: id }));
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  if (page.day === null)
    return (
      <Card>
        <Empty icon={History} title="No longer kept">
          The rows are kept for the last scoring run only, and this {noun} was not in it.
        </Empty>
      </Card>
    );
  if (show === 'main')
    return (
      <Card
        title="What the source says"
        about={`As it was when everyone was scored on ${day(page.day)}, with how each column is used. Columns that are empty for everyone are left out.`}
        flush
      >
        <Table
          label="Columns and what they hold"
          rows={page.main}
          rowKey={(r) => r.column}
          columns={[
            { title: 'Column', cell: (r) => r.column },
            { title: 'Value', wide: true, cell: (r) => written(r.value) },
            { title: 'Used for scoring', cell: (r) => <span className="muted small">{USES[r.use] ?? 'No'}</span> },
          ]}
        />
      </Card>
    );
  if (page.tables.length === 0)
    return (
      <Card>
        <Empty
          icon={LinkIcon}
          title="No joined tables"
          actions={
            <Link className="btn" href={to('map')}>
              Open the data map
            </Link>
          }
        >
          Join another table in the data map, and its rows for this {noun} show here.
        </Empty>
      </Card>
    );
  return page.tables.map((t) => (
    <Card
      key={t.name}
      title={t.name}
      about={`${[
        t.more
          ? `The ${t.dated ? 'newest' : 'first'} ${t.rows.length} rows`
          : many(t.rows.length, 'row') + (t.dated && t.rows.length > 1 ? ', newest first' : ''),
        t.byName && 'matched by name',
      ]
        .filter(Boolean)
        .join(', ')}.${t.fewer ? ' Some columns are left out.' : ''}`}
      flush
    >
      {t.rows.length === 0 ? (
        <Empty
          icon={LinkIcon}
          title={t.known ? 'No rows' : 'Not matched'}
          {...(t.byName
            ? {
                actions: (
                  <Link className="btn" href={to('map')}>
                    Open the data map
                  </Link>
                ),
              }
            : {})}
        >
          {t.known
            ? `This table has nothing about this ${noun}.`
            : t.byName
              ? `No name in this table is matched to this ${noun}, so its facts are unknown rather than none. Look at the matches in the data map.`
              : `This ${noun} has no ID of its own for this table, so its facts are unknown rather than none.`}
        </Empty>
      ) : (
        <Table
          label={`Rows of ${t.name}`}
          dense
          rows={t.rows.map((cells, at) => ({ cells, at }))}
          rowKey={(r) => String(r.at)}
          columns={t.columns.map((title, i) => ({
            title,
            cell: (r: { cells: ClientRows['main'][number]['value'][] }) => written(r.cells[i] ?? null),
          }))}
        />
      )}
    </Card>
  ));
}
