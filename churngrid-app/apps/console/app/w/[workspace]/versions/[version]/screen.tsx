'use client';
import { aOf, can, percent, type Tested, whoCan } from '@churngrid/contract';
import {
  Badge,
  Bars,
  Card,
  Empty,
  Field,
  Figures,
  Flow,
  Head,
  KeyValues,
  LineChart,
  Message,
  Slider,
  Table,
  Tabs,
} from '@churngrid/ui';
import { Search } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Moment } from '../../../../../lib/frame.tsx';
import { useOf } from '../../../../../lib/goals.tsx';
import { LiveButtons, Request } from '../../../../../lib/going-live.tsx';
import { useHere } from '../../../../../lib/inside.tsx';
import { useLive } from '../../../../../lib/live.ts';
import { METHODS, QUALITY, StageBadge, type VersionPage } from '../../../../../lib/models.tsx';
import { capital } from '../../../../../lib/scores.tsx';
import { many, number } from '../../../../../lib/sources.ts';
import { ago, day, month } from '../../../../../lib/time.ts';
import { Groups } from './groups.tsx';

export function Screen() {
  const { version } = useParams<{ version: string }>();
  const { organisation, to } = useHere();
  const { page, problem, read } = useLive<VersionPage>(useOf()('versions/one', { number: version }));
  const all = to('versions');
  if (!page)
    return problem ? (
      <>
        <Head title={`Version ${version}`} above={<Link href={all}>Versions</Link>} />
        <Card>
          <Empty
            icon={Search}
            title="This version cannot be shown"
            actions={
              <Link className="btn" href={all}>
                All versions
              </Link>
            }
          >
            {problem}
          </Empty>
        </Card>
      </>
    ) : (
      <Moment />
    );
  const { question } = page.goal;
  return (
    <>
      <Head
        title={`Version ${page.number}`}
        above={<Link href={all}>Versions</Link>}
        actions={
          <>
            <StageBadge stage={page.stage} />
            <LiveButtons page={page} read={read} />
          </>
        }
      >
        {page.note && `${page.note.replace(/\.$/, '')}. `}
        Trained {ago(page.at)} by {page.person}.
        {!can(organisation.role, 'promote') && ` You can look at it here. ${whoCan('promote')}`}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <Request page={page} />
      <Warnings page={page} />
      <Tabs
        label="About this version"
        tabs={[
          { id: 'good', title: 'How good is it?', content: <Good page={page} /> },
          {
            id: 'why',
            title: 'What drives it',
            content: (
              <Card
                title="What matters most"
                about={`How far each fact moves a score on average, up or down, in points out of 100. This is what the version learned, and not proof of why ${question.nouns} ${question.past}.`}
              >
                <Drives page={page} />
              </Card>
            ),
          },
          { id: 'from', title: 'Where it came from', content: <From page={page} /> },
          { id: 'tech', title: 'Technical detail', content: <Technical page={page} /> },
        ]}
      />
    </>
  );
}

export const bestOf = ({ result }: VersionPage) => result.methods[0] as Tested;
const inHundred = (share: number) => `${Math.round(share * 100)} in 100`;
function ruleOf({ facts, result: { rule } }: VersionPage) {
  if (!rule) return null;
  const first = rule.highest_first;
  if (rule.value !== null) return `those with ${rule.label} “${rule.value}” ${first ? 'first' : 'last'}`;
  return facts.find((f) => f.label === rule.label)?.kind === 'yes_no'
    ? `those with a ${first ? 'yes' : 'no'} for “${rule.label}” first`
    : `those with the ${first ? 'highest' : 'lowest'} “${rule.label}” first`;
}

/** What somebody has to know before they look at a single number. */
export function Warnings({ page }: { page: VersionPage }) {
  const { question } = page.goal;
  const { result, quality, dataset } = page;
  const best = bestOf(page);
  // Not known for versions from before this was counted
  const contacted = (dataset.contacted ?? 0) / dataset.rows;
  return (
    <>
      {quality === 'guessing' && (
        <Message tone="bad" title="No better than guessing.">
          Its order is too close to a random one to be of use, so it cannot go live. Add older records or another
          source, then train again.
        </Message>
      )}
      {quality === 'too_few' && (
        <Message tone="warn" title="Too few to judge.">
          Only {number(best.yes_records)} of the {question.nouns} in the test {question.past}. At least 10 are needed to
          say how good it is.
        </Message>
      )}
      {quality !== 'guessing' && quality !== 'too_few' && result.rule?.as_good && (
        <Message
          tone="warn"
          title={
            result.rule.found < best.tenth.found
              ? 'Not clearly better than a simple rule.'
              : 'A simple rule does as well.'
          }
        >
          Putting {ruleOf(page)} finds {number(result.rule.found)} in the riskiest tenth, and this version finds{' '}
          {number(best.tenth.found)}
          {result.rule.found < best.tenth.found && ', which may be luck'}. Consider using the rule until there is more
          data.
        </Message>
      )}
      {page.low_confidence && (
        <Message tone="warn" title="Low confidence.">
          It learned from {number(result.yes_records)} {question.nouns} that {question.past}
          {result.yes_records >= 100 && `, and only ${number(best.yes_records)} of them were in the test`}. With so few,
          results can swing a lot from one month to the next.
        </Message>
      )}
      {contacted > 0.1 && (
        <Message tone="info" title="Many of these had an action.">
          In {percent(contacted)} of the rows it learned from, somebody had contacted the {question.noun} before the
          outcome was known. If that kept some of them, it takes others like them for safer than they are.
        </Message>
      )}
    </>
  );
}

/** With dates, a record is in the test once for each reference date. */
export const monthly = (best: Tested) => best.rows > best.records;

/** The share found at even steps, because the curve itself has a point for each place where the score changes. */
const STEPS = Array.from({ length: 21 }, (_, i) => i / 20);
function foundAt(curve: readonly { rows: number; found: number }[], { rows, yes }: Tested): number[] {
  return STEPS.map((share) => {
    const at = share * rows;
    const after = curve.findIndex((p) => p.rows >= at);
    const [b, a] = [curve[after] ?? { rows, found: yes }, curve[after - 1] ?? { rows: 0, found: 0 }];
    const found = b.rows === a.rows ? b.found : a.found + ((b.found - a.found) * (at - a.rows)) / (b.rows - a.rows);
    return yes ? Math.min(1, found / yes) : 0;
  });
}
export const tested = ({ result: { split }, goal }: VersionPage) =>
  split.from && split.to
    ? split.from.slice(0, 7) === split.to.slice(0, 7)
      ? month(split.from)
      : `${month(split.from)} to ${month(split.to)}`
    : `${goal.question.nouns} picked at random`;

function Good({ page }: { page: VersionPage }) {
  const { question } = page.goal;
  const { result } = page;
  const { nouns, noun, past, stay } = question;
  const best = bestOf(page);
  const { tenth } = best;
  const share = best.rows > 0 ? best.yes / best.rows : 0;
  const off =
    result.groups.reduce((sum, g) => sum + g.rows * Math.abs(g.said - g.happened), 0) /
    Math.max(
      1,
      result.groups.reduce((sum, g) => sum + g.rows, 0),
    );
  // What is shown as chance is a whole number, and too coarse to divide by
  const times = share > 0 ? tenth.found / (share * tenth.rows) : 0;
  // Most groups are near zero whatever happens. The one with the highest scores is where it matters
  const top = result.groups.at(-1);
  const close =
    off < Math.min(0.03, share / 2) &&
    top !== undefined &&
    Math.abs(top.said - top.happened) < Math.max(0.03, top.happened / 5);
  const judged = page.quality !== 'guessing' && page.quality !== 'too_few' && top !== undefined;
  return (
    <div className="stack">
      <Figures
        items={[
          {
            name: 'Of its riskiest tenth',
            value: `${number(tenth.found)} of ${number(tenth.rows)}`,
            note: monthly(best)
              ? `really ${past}: ${many(tenth.yes_records, noun, nouns)} of ${number(tenth.records)}, each counted once for every month of the test`
              : `really ${past}`,
          },
          {
            name: 'By chance',
            value: `${number(tenth.by_chance)} of ${number(tenth.rows)}`,
            note: times > 1 ? `so it finds ${times.toFixed(1)} times as many` : 'so it finds no more than that',
          },
          ...(result.rule
            ? [
                {
                  name: 'A simple rule',
                  value: `${number(result.rule.found)} of ${number(tenth.rows)}`,
                  note: ruleOf(page),
                },
              ]
            : []),
          {
            name: 'Overall',
            value: QUALITY[page.quality].name,
            note: `puts ${nouns} that ${past} above ${nouns} that ${stay} ${Math.round(best.ranking * 100)} times in 100`,
          },
        ]}
      />
      <Groups page={page} monthly={monthly(best)} />
      <div className="cols">
        <Card title="How many can you find?" about={`Tested on ${tested(page)}, which it never saw in training.`}>
          <LineChart
            label={`How many of the ${nouns} that ${past} are found, by share contacted`}
            alongName={`Share of ${nouns} contacted, riskiest first`}
            along={STEPS.map((s) => percent(s))}
            write={(v) => percent(v)}
            series={[
              { name: 'This version', colour: 'c1', values: foundAt(result.curve, best) },
              ...(result.rule
                ? [{ name: 'Simple rule', colour: 'c2' as const, values: foundAt(result.rule.curve, best) }]
                : []),
              { name: 'By chance', colour: 'ref', dashed: true, values: STEPS },
            ]}
          />
          <p className="hint">
            Up the side: of all the {nouns} that {past}, the share you would have reached.
          </p>
        </Card>
        <Capacity page={page} />
      </div>
      <div className="cols">
        <Card
          title="Can you trust the percentages?"
          about={
            judged
              ? `${close ? 'Yes' : 'Roughly, so take them as a guide'}. To the group with the highest scores it gave ${percent(top.said)} on average, and ${percent(top.happened)} of them ${past}.`
              : 'The test says too little to judge that.'
          }
        >
          <LineChart
            label="What it said and what happened, in eight groups"
            alongName="Eight equal groups, lowest scores first"
            along={result.groups.map((_, i) => String(i + 1))}
            write={(v) => percent(v, 1)}
            series={[
              { name: 'What happened', colour: 'c1', values: result.groups.map((g) => g.happened) },
              { name: 'What it said', colour: 'ref', dashed: true, values: result.groups.map((g) => g.said) },
            ]}
          />
        </Card>
        <Card
          title="Methods compared"
          about={`The one that is best at putting those that ${past} first is chosen (by average precision), so its numbers are a little flattering.`}
          flush
        >
          <Table<Tested>
            label="How each method did"
            dense
            rows={result.methods}
            rowKey={(m) => m.method}
            columns={[
              {
                title: 'Method',
                cell: (m) => (
                  <span className="row">
                    {METHODS[m.method]}
                    {m.method === page.method && <Badge tone="ok">Chosen</Badge>}
                  </span>
                ),
              },
              {
                title: 'Riskiest tenth',
                number: true,
                cell: (m) => `${number(m.tenth.found)} of ${number(m.tenth.rows)}`,
              },
              { title: 'Ranks a pair correctly', number: true, cell: (m) => inHundred(m.ranking) },
            ]}
          />
        </Card>
      </div>
      {result.windows.length > 0 && (
        <Card
          title="Does it know when?"
          about={`${result.split.kind === 'time' ? 'Each window was learned and tested on months of its own. ' : ''}Expected and real should be close.${monthly(best) ? ` ${capital(aOf(noun))} counts once for every month of the test.` : ''}`}
          flush
        >
          <Table<(typeof result.windows)[number]>
            label="Windows"
            dense
            rows={result.windows}
            rowKey={(w) => String(w.days)}
            columns={[
              {
                title: 'Window',
                cell: (w) => (
                  <span className="row">
                    Within {w.days} days
                    {w.days === page.horizon && <Badge tone="info">Main score</Badge>}
                  </span>
                ),
              },
              {
                title: `Expected to ${question.will}`,
                number: true,
                cell: (w) => (w.learned ? number(Math.round(w.expected)) : 'Too little history'),
              },
              {
                title: `Really ${past}`,
                number: true,
                cell: (w) =>
                  w.learned
                    ? `${number(w.left)}${monthly(best) ? ` (${many(w.left_records, noun, nouns)})` : ''}`
                    : '–',
              },
              {
                title: 'Ranks a pair correctly',
                number: true,
                cell: (w) => (w.ranking === null ? '–' : inHundred(w.ranking)),
              },
            ]}
          />
        </Card>
      )}
    </div>
  );
}

/** From how many contacts a team can make to what they would find. */
function Capacity({ page }: { page: VersionPage }) {
  const { question } = page.goal;
  const { curve } = page.result;
  const best = bestOf(page);
  const most = curve.findLastIndex((p) => p.rows <= Math.max(60, best.rows / 2));
  const start = curve.findIndex((p) => p.rows >= best.tenth.rows);
  const [at, setAt] = useState(Math.max(0, start));
  const point = curve[at];
  if (!point) return null;
  return (
    <Card
      title="What can your team handle?"
      about={`Slide to the number of contacts you can make. ${monthly(best) ? `Each is one ${question.noun} in one month of the test.` : ''}`}
    >
      <Field label="Contacts" aside={<strong className="num">{number(point.rows)}</strong>}>
        <Slider
          min={0}
          max={Math.max(most, 0)}
          value={at}
          onChange={setAt}
          says={(i) => many(curve[i]?.rows ?? 0, 'contact')}
        />
      </Field>
      <div className="cols two" aria-live="polite">
        <div>
          <div className="big">{number(Math.round(point.found))}</div>
          <p className="muted small">
            of {number(best.yes)} that {question.past} would be reached
          </p>
        </div>
        <div>
          <div className="big">{number(Math.round(point.rows - point.found))}</div>
          <p className="muted small">
            contacts with {question.nouns} that {question.stay} anyway
          </p>
        </div>
      </div>
      <p className="hint">
        Everyone in this list scored {percent(point.chance)} or more.
        {monthly(best) &&
          ` The ${number(best.yes)} are ${many(best.yes_records, question.noun, question.nouns)}, counted in every month in which it was about to happen.`}
      </p>
    </Card>
  );
}

const SHOWN = 12;
export function Drives({ page, shown = SHOWN }: { page: VersionPage; shown?: number }) {
  const { drives } = page.result;
  const write = (v: number) => v.toFixed(1);
  const items = drives.map((d) => ({ name: d.label, value: d.points }));
  if (items.length === 0) return <p>No fact moves a score.</p>;
  return (
    <>
      <Bars items={items.slice(0, shown)} write={write} />
      {items.length > shown && (
        <details className="more">
          <summary>Show the other {number(items.length - shown)}</summary>
          <Bars items={items.slice(shown)} write={(v) => v.toFixed(2)} />
        </details>
      )}
    </>
  );
}

const KINDS = { number: 'Number', yes_no: 'Yes or no', category: 'Category' } as const;
function From({ page }: { page: VersionPage }) {
  const { to } = useHere();
  const { settings, dataset, copies, facts, goal } = page;
  return (
    <div className="stack">
      <Card title="From your data to this version">
        <div className="stack">
          <Flow
            link={Link}
            steps={[
              {
                name: 'Source copies',
                what: many(copies.length, 'table'),
                note: copies.map((c) => c.table).join(', '),
                href: to('sources'),
              },
              {
                name: 'Data map',
                what: `Version ${settings.map}`,
                note: 'What the columns mean',
                href: to('map'),
              },
              {
                name: 'Recipe',
                what: `Version ${settings.recipe}`,
                note: `${many(settings.steps, 'step')} on`,
                href: to('recipe'),
              },
              { name: 'Dataset', what: `${number(dataset.rows)} rows`, note: many(facts.length, 'fact') },
              { name: 'Model', what: `Version ${page.number}`, note: METHODS[page.method] },
            ]}
          />
          <KeyValues
            items={[
              [
                'Question',
                `Will they ${goal.question.will} within ${page.horizon} days? (version ${settings.question})`,
              ],
              [
                'Learned from',
                `${number(dataset.records)} ${goal.question.nouns}, of which ${number(dataset.outcomes)} ${goal.question.past}`,
              ],
              ['Reference dates', `${day(dataset.from)} to ${day(dataset.to)}`],
              ...copies.map(
                (c) =>
                  [
                    `Copies of ${c.table}`,
                    c.copies === 1
                      ? `The one from ${day(c.last)}`
                      : `${number(c.copies)}, from ${day(c.first)} to ${day(c.last)}`,
                  ] as const,
              ),
            ]}
          />
          <p className="hint">
            The data map and the recipe open as they are today. Their older versions are listed at the bottom.
          </p>
        </div>
      </Card>
      <Card
        title="Facts it uses"
        about="Each worked out as it stood on every reference date, as far as that is known."
        flush
      >
        <Table<(typeof facts)[number]>
          label="Each fact and what it is"
          dense
          rows={facts}
          rowKey={(f) => `${f.label} ${f.from}`}
          columns={[
            { title: 'Fact', cell: (f) => <strong className="wrap">{f.label}</strong> },
            {
              title: 'Comes from',
              wide: true,
              cell: (f) => (
                <span className="wrap">
                  {f.from}
                  {f.since && (
                    <span className="muted small">
                      {' '}
                      Kept since {day(f.since)}. For earlier dates that first value is used
                    </span>
                  )}
                </span>
              ),
            },
            { title: 'Kind', cell: (f) => KINDS[f.kind] },
          ]}
        />
      </Card>
    </div>
  );
}

function Technical({ page }: { page: VersionPage }) {
  const { result, dataset, goal } = page;
  const { split } = result;
  const best = bestOf(page);
  const { question } = goal;
  const [line, setLine] = useState(Math.round(page.high * 100));
  const at = result.lines.find((l) => l.at === line);
  const three = (n: number) => n.toFixed(3);
  return (
    <div className="stack">
      <div className="cols">
        <Card title="Measures" about="On the test only, before the chosen method learned from all months.">
          <KeyValues
            items={[
              ['Method', METHODS[page.method]],
              ['Area under the ROC curve', `${three(best.ranking)}. How often a pair is ranked correctly`],
              [
                'Average precision',
                `${three(best.average_precision)}, and ${three(best.yes / Math.max(1, best.rows))} by chance. How many of those at the top really ${question.past}`,
              ],
              [
                'Brier score',
                `${best.brier.toFixed(4)}, and ${best.brier_average.toFixed(4)} for always saying the average. How far the percentages are off, so lower is better`,
              ],
              [
                'Split',
                split.kind === 'time'
                  ? 'By time, on the latest months'
                  : split.few_dates
                    ? 'At random by record, because there are too few reference dates'
                    : 'At random by record, because outcomes have no dates',
              ],
              [
                'Rows',
                `${number(split.train)} to learn from, ${number(split.gap)} left out as a gap, ${number(split.test)} to test`,
              ],
              ['Records in the test', `${number(best.records)}, of which ${number(best.yes_records)} ${question.past}`],
              [
                'Calibration',
                'Platt scaling, in three passes split by record. It makes a score of 20% mean about 20 in 100',
              ],
              ['Uneven outcomes', 'Weights. No rows are copied or made up'],
            ]}
          />
        </Card>
        <Card
          title="At a chosen risk line"
          about={`How the test would have gone if everyone from this score up counted as high risk.${monthly(best) ? ` Each is one ${question.noun} in one month of the test.` : ''}`}
        >
          <div className="stack">
            <Field label="Risk line" aside={<strong className="num">{line}%</strong>}>
              <Slider min={1} max={99} value={line} onChange={setLine} says={(v) => `${v}%`} />
            </Field>
            <div aria-live="polite">
              <KeyValues
                items={[
                  ['Flagged', number(at?.rows ?? 0)],
                  ['Right', `${number(at?.found ?? 0)} really ${question.past}`],
                  ['Wrong', `${number((at?.rows ?? 0) - (at?.found ?? 0))} ${question.stay}`],
                  ['Missed', `${number(best.yes - (at?.found ?? 0))} ${question.past} and were not flagged`],
                ]}
              />
            </div>
          </div>
        </Card>
      </div>
      <Card title="Model file" about="Kept as plain data (JSON) and never as code, so opening one cannot run anything.">
        <KeyValues
          items={[
            ['Fingerprint (SHA-256)', <code key="f">{result.fingerprint}</code>],
            ['Dataset', <code key="d">{dataset.fingerprint}</code>],
            ['Size', `${number(Math.ceil((result.sizes.manifest + result.sizes.model) / 1024))} KB`],
            ['Random seed', `${result.seed}. Whatever is drawn at random starts from it, so it can be made again`],
            ['Engine', result.engine],
            [
              'Libraries',
              Object.entries(result.libraries)
                .map(([name, v]) => `${name} ${v}`)
                .join(', '),
            ],
          ]}
        />
      </Card>
    </div>
  );
}
