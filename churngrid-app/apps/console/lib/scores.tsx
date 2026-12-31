import {
  aOf,
  type Bands,
  type ColumnType,
  can,
  capital,
  chanceOf,
  type Fact,
  factValue,
  percent,
  type Question,
  type Tested,
  untested,
  type Value,
  whoCan,
} from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Empty,
  type Heat,
  LinkButton,
  Message,
  Progress,
  Ramp,
  Reasons,
  useToast,
} from '@churngrid/ui';
import { CircleAlert, CircleCheck, CircleDot, Refresh, Users } from '@churngrid/ui/icons';
import Link from 'next/link';
import { type ReactNode, useEffect, useRef } from 'react';
import { useAt } from './add-file.tsx';
import { ask, Refused } from './ask.ts';
import { useHere } from './here.tsx';
import { many } from './sources.ts';
import { shortDay } from './time.ts';

/** What the API says about scores. Times arrive as text. */
export type Band = 'high' | 'medium' | 'low';
export interface Reason extends Pick<Fact, 'label' | 'kind' | 'unit'> {
  fact: string;
  value: Value;
  points: number;
}
export interface ScoreRow {
  id: string;
  name: string;
  owner: string | null;
  rank: number;
  chance: number;
  band: Band;
  soon: number | null;
  change: number | null;
  money: number | null;
  value: number | null;
  reasons: Reason[];
}
export interface RunRow {
  id: string;
  at: string;
  /** What the facts were worked out as of. */
  day: string;
  /** When the main table was copied last. */
  copied: string;
  horizon: number;
  version: number;
  /** False when nobody could test that version. */
  tested: boolean;
  why: string;
  person: string;
  records: number;
  high: number;
  medium: number;
  /** Where the bands began on that day. */
  bands: Bands;
  value: number | null;
  /** How many have no amount, and are not in the value. */
  unvalued: number;
}
export interface Common {
  goal: { id: string; question: Question };
  live: number | null;
  bands: Bands;
  run: RunRow | null;
  scoring: { working: boolean; stopping: boolean; progress: number; doing: string | null; problem: string | null };
  working: boolean;
}
export interface OverviewPage extends Common {
  before: { day: string; high: number } | null;
  test: { tenth: Tested['tenth']; low_confidence: boolean } | null;
  squares: (Pick<ScoreRow, 'id' | 'name' | 'owner' | 'chance' | 'band' | 'value'> & { most: string | null })[];
  first: ScoreRow[];
  trend: { day: string; version: number; records: number; high: number }[];
  newer: number | null;
  renewals: { id: string; name: string; day: string; money: number | null }[] | null;
  undated: boolean;
}
export interface ClientsPage extends Common {
  rows: ScoreRow[];
  found: number;
  owners: string[];
  unowned: boolean;
  before: string | null;
  size: number;
}
export interface ClientPage extends Common {
  client: ScoreRow & { term: number | null; starting_point: number; chances: { days: number; chance: number }[] };
  by: RunRow;
  changed: {
    day: string;
    chance: number;
    facts: (Pick<Fact, 'label' | 'kind' | 'unit'> & { from: Value; to: Value; points: number })[];
  } | null;
  other: { version: number; chance: number } | null;
  past: { day: string; chance: number; version: number }[];
}
export interface ClientRows {
  day: string | null;
  main: { column: string; value: Value; use: string }[];
  tables: {
    name: string;
    columns: string[];
    rows: Value[][];
    more: boolean;
    dated: boolean;
    fewer: boolean;
    known: boolean;
    byName: boolean;
  }[];
}
export interface RunsPage extends Common {
  runs: RunRow[];
  found: number;
  size: number;
}

/** One answer, for a record that was asked for by itself (FR-82). */
export interface OneScore
  extends Pick<ClientPage['client'], 'chance' | 'band' | 'starting_point' | 'reasons' | 'chances' | 'value'> {
  /** Null for a "what if", which is not kept. */
  id: string | null;
  record: string | null;
  name: string | null;
  version: number;
  tested: boolean;
  day: string;
  horizon: number;
  warnings: { field: string | null; message: string }[];
  took_ms: number;
}
export interface SentColumn {
  name: string;
  type: ColumnType;
  low: number | null;
  high: number | null;
  values: string[];
}
export interface ScoreOnePage {
  goal: { id: string; question: Question };
  live: number | null;
  /** Whether anybody could test the version that is live. */
  tested: boolean;
  bands: Bands;
  horizon: number;
  /** The column with the ID. */
  id: string;
  columns: SentColumn[];
  tables: { name: string; dated: boolean; byName: boolean; columns: SentColumn[] }[];
  moves: Move[];
  recent: (Pick<OneScore, 'chance' | 'band' | 'record' | 'name' | 'version'> & {
    id: string;
    at: string;
    person: string;
    route: string;
  })[];
}
/** A fact that a "what if" can move. */
export interface Move extends Pick<Fact, 'label' | 'kind' | 'unit'>, Pick<SentColumn, 'low' | 'high' | 'values'> {
  fact: string;
}

/** Beside scores of versions that nobody could test (FR-183). Once on a page, and not on each row. */
export function Untested(props: { by: { version: number | null; tested: boolean }[]; question: Question }) {
  const which = new Set(props.by.flatMap((b) => (b.tested || b.version === null ? [] : [b.version])));
  if (which.size === 0) return null;
  return (
    <Message tone="warn">
      {untested(
        [...which].sort((a, b) => a - b),
        props.question,
      )}
    </Message>
  );
}
export function BandBadge({ band }: { band: Band }) {
  const [tone, icon] = LOOKS[band];
  return (
    <Badge tone={tone} icon={icon}>
      {capital(band)} risk
    </Badge>
  );
}
const LOOKS = {
  high: ['bad', CircleAlert],
  medium: ['warn', CircleDot],
  low: ['ok', CircleCheck],
} as const;
export function Risk({ chance, band, bands }: { chance: number; band: Band; bands: Bands }) {
  const [tone, icon] = LOOKS[band];
  return (
    <Badge tone={tone} icon={icon}>
      {chanceOf(chance, bands)} {band}
    </Badge>
  );
}
/** The facts that raised it most, each with its push in points, for one line in a list (FR-88). */
export const mainReasons = (reasons: Reason[]) =>
  reasons
    .filter((r) => r.points >= 0.5)
    .map((r) => `${r.label}: ${factValue(r, r.value)} (+${r.points.toFixed(0)})`)
    .join(', ') || 'Nothing raised it much';
/** Where a line would join scores of two versions, which cannot be compared (FR-92). */
export const breaksIn = (days: { version: number }[]) =>
  days.flatMap((d, i) => (i > 0 && d.version !== days[i - 1]?.version ? [i] : []));
/** Each day along a chart, with the version where there was more than one. */
export const daysOf = (days: { day: string; version: number }[]) =>
  days.map((d) => `${shortDay(d.day)}${breaksIn(days).length > 0 ? `, v${d.version}` : ''}`);
/** `before` is the day that it is compared with, if there is one. */
export function Change({ by, before }: { by: number | null; before: string | null }) {
  if (by === null) return <span className="muted">{before ? 'New' : 'Not yet'}</span>;
  if (Math.abs(by) < 0.005) return <span className="muted">No change</span>;
  const points = Math.round(Math.abs(by) * 100);
  return (
    <span className="nowrap">
      <span aria-hidden="true">{by > 0 ? '▲' : '▼'}</span> {by > 0 ? 'up' : 'down'}{' '}
      {points < 1 ? 'under 1 point' : many(points, 'point')}
    </span>
  );
}

export const heatOf = (chance: number, { high, medium }: Bands): Heat =>
  chance >= Math.min(1, high * 1.6) ? 4 : chance >= high ? 3 : chance >= medium ? 2 : chance >= medium / 2 ? 1 : 0;
export function HeatKey({ bands: { high, medium } }: { bands: Bands }) {
  // Bands can be anywhere, so half of a small one still has to say something
  const at = (share: number) => percent(share, Math.round(share * 1000) % 10 ? 1 : 0);
  const top = Math.min(1, high * 1.6);
  return (
    <Ramp
      steps={[
        `Under ${at(medium / 2)}`,
        `${at(medium / 2)} to ${at(medium)}`,
        `${at(medium)} to ${at(high)}, medium risk`,
        ...(top < 1
          ? [`${at(high)} to ${at(top)}, high risk`, `${at(top)} or more`]
          : [`${at(high)} or more, high risk`]),
      ]}
    />
  );
}

const TOP = 5;
/** Why a score is what it is: how far each fact pushed it, in points (FR-85 to FR-88). */
export function Pushes({
  of: { chance, starting_point, reasons },
  noun,
  all,
}: {
  of: Pick<ClientPage['client'], 'chance' | 'starting_point' | 'reasons'>;
  noun: string;
  all: boolean;
}) {
  const shown = all ? reasons : reasons.slice(0, TOP);
  const rest = reasons.slice(shown.length);
  if (reasons.length === 0)
    return (
      <Empty icon={CircleCheck} title="Nothing stands out">
        This {noun} has nothing unusual in anything this version looks at.
      </Empty>
    );
  return (
    <Reasons
      items={[
        ...shown.map((r) => ({ name: r.label, value: factValue(r, r.value), points: r.points })),
        ...(rest.length > 0
          ? [
              {
                name: 'Everything else',
                value: many(rest.length, 'smaller reason'),
                points: rest.reduce((sum, r) => sum + r.points, 0),
              },
            ]
          : []),
      ]}
      footnote={
        <>
          Points add up from a starting point of {percent(starting_point, 1)}, for {aOf(noun)} with nothing unusual, to
          this score of {percent(chance, 1)}. <span className="nowrap">Red raises the risk,</span> blue lowers it.
        </>
      }
    />
  );
}
export const AllOrTop = (props: { count: number; all: boolean; onChange: (all: boolean) => void }) =>
  props.count > TOP && (
    <LinkButton onClick={() => props.onChange(!props.all)}>
      {props.all ? `Show the top ${TOP} reasons` : `Show all ${props.count} reasons`}
    </LinkButton>
  );

/** What the list of clients of a question was narrowed down to last, for the way back to it. */
export const listed = { goal: '', query: '' };
export const useClientLink = () => {
  const { to } = useHere();
  return (id: string) => to(`clients/one?id=${encodeURIComponent(id)}`);
};
export function ClientLink({ id, children }: { id: string; children: ReactNode }) {
  return <Link href={useClientLink()(id)}>{children}</Link>;
}

/** Scores everyone now, whatever the clock says (FR-89). */
export function ScoreEveryone(props: { page: Common; busy: string; doing: Doing; primary?: boolean }) {
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const { page, busy, doing, primary } = props;
  const why = !can(organisation.role, 'promote')
    ? whoCan('promote')
    : page.live === null
      ? 'Put a version live first.'
      : undefined;
  return (
    <Button
      icon={Refresh}
      {...(primary ? { kind: 'primary' } : {})}
      why={why}
      busy={page.working || busy === 'score'}
      onClick={() => doing('score', () => tried(say, () => ask(`${at}/runs`, { goal: page.goal.id }, me.token)))}
    >
      Score everyone now
    </Button>
  );
}
type Doing = (what: string, work: () => Promise<void>) => Promise<void>;

/** What is going on, or what went wrong the last time. Says so when it ends, for whoever waits on the page. */
export function ScoringNow({ page, doing }: { page: Common; doing: Doing }) {
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const { scoring, run, goal } = page;
  const was = useRef({ working: scoring.working, run: run?.id });
  useEffect(() => {
    if (was.current.working && !scoring.working && run?.id !== was.current.run)
      say(`All ${goal.question.nouns} are scored`);
    was.current = { working: scoring.working, run: run?.id };
  }, [scoring.working, run?.id, goal.question.nouns, say]);
  if (scoring.working)
    return (
      <div role="status">
        <Message
          tone="info"
          title={`Scoring all ${goal.question.nouns}.`}
          below={<Progress percent={scoring.progress} label="Scoring everyone" />}
          actions={
            can(organisation.role, 'promote') && (
              <Button
                small
                busy={scoring.stopping}
                onClick={() =>
                  doing('stop', () => tried(say, () => ask(`${at}/runs/stop`, { goal: goal.id }, me.token)))
                }
              >
                Stop
              </Button>
            )
          }
        >
          {scoring.doing ? `${scoring.doing}. ` : 'It starts in a moment. '}
          {run && 'Until it is done, this page shows the scores from before.'}
        </Message>
      </div>
    );
  if (!scoring.problem) return null;
  return (
    <Message tone="bad" title="The last scoring run did not finish.">
      {scoring.problem} {run ? 'This page still shows the scores from before. ' : ''}
      {page.live !== null &&
        can(organisation.role, 'promote') &&
        'You can start it again with “Score everyone now” under Scoring runs.'}
    </Message>
  );
}
async function tried(say: ReturnType<typeof useToast>, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    say(e.message, 'bad');
  }
}

/** A run that found nobody to score has nothing to show, and that is nearly always the data map. */
export function NobodyActive({ page }: { page: Common }) {
  const { to } = useHere();
  const { nouns, past } = page.goal.question;
  return (
    <Card>
      <Empty
        icon={Users}
        title={`No active ${nouns}`}
        actions={
          <Link className="btn" href={to('map')}>
            Open the data map
          </Link>
        }
      >
        The newest copy says that all {nouns} {past}, so nobody was scored. If that is wrong, check in the data map
        which column says so.
      </Empty>
    </Card>
  );
}
