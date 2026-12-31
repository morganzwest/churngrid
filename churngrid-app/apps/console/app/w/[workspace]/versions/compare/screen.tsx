'use client';
import { can, capital, percent, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Dropdown, Empty, Field, Head, LineChart, Message, Progress, Table } from '@churngrid/ui';
import { Branch } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { useAt } from '../../../../../lib/add-file.tsx';
import { ask, Refused } from '../../../../../lib/ask.ts';
import { Moment } from '../../../../../lib/frame.tsx';
import { useOf } from '../../../../../lib/goals.tsx';
import { LiveButtons, Request, sameTest } from '../../../../../lib/going-live.tsx';
import { useHere } from '../../../../../lib/inside.tsx';
import { useEnded, useLive } from '../../../../../lib/live.ts';
import type { VersionPage as Setting } from '../../../../../lib/map.ts';
import { METHODS, QUALITY, STAGES, type VersionPage, type VersionsPage } from '../../../../../lib/models.tsx';
import { ClientLink } from '../../../../../lib/scores.tsx';
import { many, number } from '../../../../../lib/sources.ts';
import { ago } from '../../../../../lib/time.ts';
import { Differences } from '../../../../../lib/versions.tsx';
import { bestOf, foundAt, inHundred, STEPS, tested } from '../[version]/screen.tsx';

/** Two versions side by side, and what would change today with the second one (FR-99). */
export function Screen() {
  const { to } = useHere();
  const router = useRouter();
  const asked = useSearchParams();
  const { page, problem, read } = useLive<VersionsPage>(useOf()('versions'));
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { versions } = page;
  const above = <Link href={to('versions')}>Versions</Link>;
  const [newest, older] = versions;
  if (!newest || !older)
    return (
      <>
        <Head title="Compare versions" above={above} />
        <Card>
          <Empty
            icon={Branch}
            title="Two versions are needed"
            actions={
              <Link className="btn" href={to('train')}>
                Go to training
              </Link>
            }
          >
            Train another one, then compare them here.
          </Empty>
        </Card>
      </>
    );
  const live = versions.find((v) => v.stage === 'live')?.number;
  const named = (what: string, not?: number) =>
    versions.find((v) => String(v.number) === asked.get(what) && v.number !== not)?.number;
  // Without a choice: the version that answers now, and the newest of the others
  const chosen = named('second', named('first'));
  const first = named('first') ?? [live, older.number, newest.number].find((n) => n !== undefined && n !== chosen);
  const second = chosen ?? (first === newest.number ? older : newest).number;
  if (first === undefined) return null;
  const compare = (pair: { first: number; second: number }) =>
    router.replace(to(`versions/compare?first=${pair.first}&second=${pair.second}`));
  const choose = (which: 'first' | 'second', not: number) => (
    <Field label={which === 'first' ? 'Version to replace' : 'Version to use instead'}>
      <Dropdown
        value={String(which === 'first' ? first : second)}
        options={versions
          .filter((v) => v.number !== not)
          .map((v) => ({
            value: String(v.number),
            label: `Version ${v.number}, ${STAGES[v.stage].name.toLowerCase()}`,
          }))}
        onChange={(value) => compare({ first, second, [which]: Number(value) })}
      />
    </Field>
  );
  const link = (n: number) => <Link href={to(`versions/${n}`)}>version {n}</Link>;
  return (
    <>
      <Head
        title="Compare versions"
        above={above}
        actions={<Button onClick={() => compare({ first: second, second: first })}>Swap the two</Button>}
      >
        What would change with {link(second)} in place of {link(first)}.{' '}
        {live === undefined ? 'None is live now.' : `Version ${live} is live now.`}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <div className="fields">
        {choose('first', second)}
        {choose('second', first)}
      </div>
      <Pair key={`${first} ${second}`} {...{ first, second }} changed={read} />
    </>
  );
}

function Pair(props: { first: number; second: number; changed: () => Promise<unknown> }) {
  const of = useOf();
  const a = useLive<VersionPage>(of('versions/one', { number: String(props.first) }));
  const b = useLive<VersionPage>(of('versions/one', { number: String(props.second) }));
  const problem = a.problem || b.problem;
  return (
    <>
      {problem && <Message tone="bad">{problem}</Message>}
      {a.page && b.page ? (
        <Both a={a.page} b={b.page} read={() => Promise.all([a.read(), b.read(), props.changed()])} />
      ) : (
        !problem && <Moment />
      )}
    </>
  );
}

/** As many facts as somebody takes in at once. The others are one press away. */
const SHOWN = 10;
function Both({ a, b, read }: { a: VersionPage; b: VersionPage; read: () => Promise<unknown> }) {
  const { question } = b.goal;
  const [first, second] = [`Version ${a.number}`, `Version ${b.number}`];
  const [x, y] = [bestOf(a), bestOf(b)];
  const times = ({ tenth, yes, rows }: typeof x) =>
    yes > 0 ? `${(tenth.found / ((yes / rows) * tenth.rows)).toFixed(1)} times` : 'Not known';
  const caught = (t: typeof x) => `${number(t.tenth.found)} of ${number(t.tenth.rows)}`;
  const overall = (page: VersionPage) => (
    <span className="row end">
      <Badge tone={QUALITY[page.quality].tone}>{QUALITY[page.quality].name}</Badge>
      {page.low_confidence && <Badge tone="warn">Low confidence</Badge>}
    </span>
  );
  // By what each fact is, because its name can be another in another version
  const facts = new Map<string, { fact: string; label: string; points: [number?, number?] }>();
  for (const [i, page] of [a, b].entries())
    for (const { fact, label, points } of page.result.drives) {
      const known = facts.get(fact)?.points ?? [];
      known[i] = points;
      facts.set(fact, { fact, label, points: known });
    }
  const most = [...facts.values()].sort((p, q) => Math.max(...both(q)) - Math.max(...both(p)));
  function both({ points: [p = 0, q = 0] }: { points: [number?, number?] }) {
    return [p, q];
  }
  const said = (value: number | undefined) => value?.toFixed(1) ?? 'Not used';
  const relies = (label: string, rows: typeof most) => (
    <Table<(typeof most)[number]>
      label={label}
      dense
      rows={rows}
      rowKey={(f) => f.fact}
      columns={[
        { title: 'Fact', cell: (f) => <span className="wrap">{f.label}</span> },
        { title: first, number: true, cell: (f) => said(f.points[0]) },
        { title: second, number: true, cell: (f) => said(f.points[1]) },
      ]}
    />
  );
  return (
    <div className="stack">
      <Request page={b} />
      <OtherTest a={a} b={b} />
      {a.horizon !== b.horizon && (
        <Message tone="warn" title="They do not look equally far ahead.">
          {first} says what may happen within {a.horizon} days, and version {b.number} within {b.horizon} days. A higher
          chance over more days is not a higher risk.
        </Message>
      )}
      <Card
        title="Results"
        about="Higher is better, unless the row says otherwise."
        actions={<LiveButtons page={b} read={read} named />}
        flush
      >
        <Table<[string, ReactNode, ReactNode]>
          label="How each did in its test"
          rows={[
            ['Overall', overall(a), overall(b)],
            [`Riskiest tenth that really ${question.past}`, caught(x), caught(y)],
            ['Better than picking at random', times(x), times(y)],
            ['Ranks a pair correctly', inHundred(x.ranking), inHundred(y.ranking)],
            ['How far the percentages are off (lower is better)', x.brier.toFixed(3), y.brier.toFixed(3)],
            [
              `Learned from ${question.nouns} that ${question.past}`,
              number(a.result.yes_records),
              number(b.result.yes_records),
            ],
            ['Method', METHODS[a.method], METHODS[b.method]],
            ['Tested on', tested(a), tested(b)],
          ]}
          rowKey={([name]) => name}
          columns={[
            { title: 'Result', cell: ([name]) => <strong className="wrap">{name}</strong> },
            { title: first, number: true, cell: (r) => r[1] },
            { title: second, number: true, cell: (r) => r[2] },
          ]}
        />
      </Card>
      <Today a={a} b={b} />
      <div className="cols">
        <Card title="How many each would find">
          <LineChart
            label={`How many of the ${question.nouns} that ${question.past} each version finds, by share contacted`}
            alongName={`Share of ${question.nouns} contacted, riskiest first`}
            along={STEPS.map((s) => percent(s))}
            write={(v) => percent(v)}
            series={[
              { name: first, colour: 'c2', values: foundAt(a.result.curve, x) },
              { name: second, colour: 'c1', values: foundAt(b.result.curve, y) },
              { name: 'By chance', colour: 'ref', dashed: true, values: STEPS },
            ]}
          />
          <p className="hint">The further a line is above the dashed one, the more of them it finds early.</p>
        </Card>
        <Card
          title="What each relies on"
          about="How far each fact moves a score on average, in points out of 100."
          flush={most.length > 0}
        >
          {most.length > 0 ? (
            relies('The facts that count most', most.slice(0, SHOWN))
          ) : (
            <p>No fact moves a score in either.</p>
          )}
          {most.length > SHOWN && (
            <details className="more inset">
              <summary>Show the other {many(most.length - SHOWN, 'fact')}</summary>
              {relies('The other facts', most.slice(SHOWN))}
            </details>
          )}
        </Card>
      </div>
      <Settings a={a} b={b} />
    </div>
  );
}

/** Whether their results can be compared at all. An old model cannot be tested on other months by itself. */
function OtherTest({ a, b }: { a: VersionPage; b: VersionPage }) {
  const { to } = useHere();
  const [older, newer] = a.number < b.number ? [a, b] : [b, a];
  const [one, two] = [older.result.split, newer.result.split];
  const { nouns } = b.goal.question;
  if (sameTest(one, two)) return null;
  const title = 'They were tested on different records.';
  const alike = one.kind === two.kind;
  if (two.kind === 'random')
    return (
      <Message tone="warn" title={title}>
        {alike ? 'Each' : `Version ${newer.number}`} was tested on {nouns} picked at random
        {!alike && `, and version ${older.number} on ${tested(older)}`}, so small differences mean little.
      </Message>
    );
  if (alike && one.from === two.from && one.to === two.to)
    return (
      <Message tone="warn" title={title}>
        The months are the same, but the data has changed since. Small differences mean little.
      </Message>
    );
  const { behind, sameRecipe } = older;
  return (
    <Message
      tone="warn"
      title={alike ? 'They were tested on different months.' : title}
      actions={
        <Link className="btn sm" href={to(sameRecipe ? 'train' : `recipe?version=${older.settings.recipe}`)}>
          {sameRecipe ? 'Train again' : `Open recipe v${older.settings.recipe}`}
        </Link>
      }
    >
      Version {older.number} on {tested(older)}, and version {newer.number} on {tested(newer)}, so small differences
      mean little. To test the older one on the newest months,{' '}
      {!behind
        ? 'train again: its settings are the ones in use.'
        : sameRecipe
          ? 'train again: its recipe is the one in use. The data map and the number of days are those of today.'
          : 'restore its recipe and train again. That recipe is then the one in use, with the data map and the number of days of today.'}
    </Message>
  );
}

interface Compared {
  working: boolean;
  stopping: boolean;
  cancelled: boolean;
  others: boolean;
  progress: number;
  problem: string | null;
  result: {
    at: string;
    records: number;
    onlyFirst: number;
    onlySecond: number;
    up: number;
    down: number;
    moved: { id: string; name: string; first: number; second: number }[];
  } | null;
}
function Today({ a, b }: { a: VersionPage; b: VersionPage }) {
  const { me, organisation, goal } = useHere();
  const at = useAt();
  const pair = { first: a.number, second: b.number };
  const { page, problem, busy, doing } = useLive<Compared>(
    useOf()('versions/compare', { first: String(a.number), second: String(b.number) }),
  );
  useEnded(Boolean(page?.working), !page?.problem && !page?.cancelled && 'The comparison is ready');
  const [refused, setRefused] = useState('');
  const others = page?.others ? 'Another comparison is under way. Wait until it has finished.' : undefined;
  // From here on the page says it itself
  const known = Boolean(others || page?.working);
  useEffect(() => {
    if (known) setRefused('');
  }, [known]);
  const { noun, nouns } = b.goal.question;
  const mayNot = can(organisation.role, 'build') ? undefined : whoCan('build');
  const press = (words: string, path = '', why?: string) => (
    <Button
      busy={busy !== ''}
      why={mayNot ?? why}
      onClick={() =>
        doing('press', async () => {
          setRefused('');
          try {
            await ask(`${at}/versions/compare${path}`, { goal: goal.id, ...pair }, me.token);
          } catch (e) {
            if (!(e instanceof Refused)) throw e;
            setRefused(e.message);
          }
        })
      }
    >
      {words}
    </Button>
  );
  const { result } = page ?? {};
  const wrong = refused || problem || page?.problem;
  const alone = (n: number, version: number) => `${many(n, noun, nouns)} only with version ${version}`;
  return (
    <Card
      title="What would change today"
      about={`Every active ${noun} is scored with both. No score changes until you put a version live.`}
    >
      <div className="stack">
        {wrong && <Message tone="bad">{wrong}</Message>}
        {!page ? (
          !problem && <Moment />
        ) : page.working ? (
          <>
            <p role="status">
              {page.stopping ? 'Cancelling.' : 'Scoring with both versions. You can leave this page.'}
            </p>
            <Progress percent={page.progress} label="Scoring with both versions" />
            {!page.stopping && <div className="row">{press('Cancel', '/stop')}</div>}
          </>
        ) : !result ? (
          <>
            {page.cancelled && <p role="status">It was cancelled, and nothing was kept.</p>}
            <div className="row">{press(wrong || page.cancelled ? 'Try again' : 'Score with both', '', others)}</div>
            {(mayNot ?? others) && <p className="muted small">{mayNot ?? others}</p>}
          </>
        ) : (
          <>
            <p role="status">
              {result.up + result.down === 0 ? (
                `No ${noun} would move to another risk band.`
              ) : (
                <>
                  <strong>
                    {number(result.up + result.down)} of {many(result.records, noun, nouns)}
                  </strong>{' '}
                  would move to another risk band: {number(result.up)} to a higher risk and {number(result.down)} to a
                  lower one.
                </>
              )}
            </p>
            {result.onlyFirst + result.onlySecond > 0 && (
              <p>
                Not counted there, because the data maps differ:{' '}
                {[
                  result.onlyFirst > 0 && alone(result.onlyFirst, a.number),
                  result.onlySecond > 0 && alone(result.onlySecond, b.number),
                ]
                  .filter(Boolean)
                  .join(', and ')}
                .
              </p>
            )}
            {result.moved.length > 0 && (
              <>
                <h3>
                  {result.up + result.down > result.moved.length
                    ? `The ${result.moved.length} that would move the furthest`
                    : 'Those that would move'}
                </h3>
                <Table<(typeof result.moved)[number]>
                  label="Those that would move the furthest"
                  dense
                  rows={result.moved}
                  rowKey={(m) => m.id}
                  columns={[
                    { title: capital(noun), cell: (m) => <ClientLink id={m.id}>{m.name}</ClientLink> },
                    { title: `Version ${a.number}`, number: true, cell: (m) => percent(m.first) },
                    { title: `Version ${b.number}`, number: true, cell: (m) => percent(m.second) },
                  ]}
                />
              </>
            )}
            <div className="row apart">
              <span className="muted small">
                Worked out {ago(result.at)}, with the data and the risk bands of that moment.
              </span>
              {press('Work out again', '', others)}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

const KINDS = [
  { kind: 'question', what: 'Question', path: 'questions/versions/one' },
  { kind: 'map', what: 'Data map', path: 'map/versions/one' },
  { kind: 'recipe', what: 'Recipe', path: 'recipe/versions/one' },
] as const;
function Settings({ a, b }: { a: VersionPage; b: VersionPage }) {
  const other = KINDS.filter(({ kind }) => a.settings[kind] !== b.settings[kind]);
  return (
    <Card title="What was set differently">
      <div className="stack">
        {other.length === 0 && (
          <p>Nothing. Both learned with the same question, data map and recipe, from the data of their day.</p>
        )}
        {other.map((what) => (
          <Changed key={what.kind} {...what} {...{ a, b }} />
        ))}
      </div>
    </Card>
  );
}
function Changed(props: (typeof KINDS)[number] & { a: VersionPage; b: VersionPage }) {
  const { kind, what, path, a, b } = props;
  const [first, second] = [a.settings[kind], b.settings[kind]];
  const { page, problem } = useLive<Setting>(
    useOf()(path, {
      ...(kind === 'question' && { kind }),
      number: String(second),
      against: String(first),
    }),
  );
  return (
    <div className="stack sm">
      <h3>{what}</h3>
      <p>
        Version {a.number} uses {what.toLowerCase()} v{first}, and version {b.number} uses v{second}.
      </p>
      {problem && <Message tone="bad">{problem}</Message>}
      {!page ? (
        !problem && <Moment />
      ) : page.differences.length > 0 ? (
        <Differences rows={page.differences} before={`v${first}`} after={`v${second}`} />
      ) : (
        <p className="muted">Both say the same.</p>
      )}
    </div>
  );
}
