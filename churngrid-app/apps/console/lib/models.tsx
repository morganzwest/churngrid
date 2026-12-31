import type { Dataset, Fact, LeaveOut, Method, Quality, Question, Tested, TrainResult } from '@churngrid/contract';
import { Badge, Table, type Tone } from '@churngrid/ui';
import { CircleCheck, CircleDot, Clock, History, type Icon } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useHere } from './inside.tsx';
import type { Lookups } from './outside.tsx';
import { number } from './sources.ts';
import { day } from './time.ts';
import type { Training } from './told.ts';

/** What the API says about training and versions. Times arrive as text. */
export type Stage = 'candidate' | 'waiting' | 'live' | 'retired';
export interface VersionRow {
  number: number;
  stage: Stage;
  note: string;
  person: string;
  at: string;
  method: Method;
  quality: Quality;
  low_confidence: boolean;
  tenth: Tested['tenth'];
  /** It learned from somebody who was erased, and has to be replaced by this day (FR-154). */
  replaceBy: string | null;
}
interface Goal {
  id: string;
  question: Question;
}
export interface TrainPage {
  goal: Goal;
  map: number | null;
  recipe: number | null;
  fitting: { working: boolean; problem: string | null } | null;
  drafts: boolean;
  checks: CheckLine[] | null;
  fresh: boolean;
  checking: boolean;
  problem: string | null;
  /** Null when the recipe does not ask Companies House. */
  companies: Lookups | null;
  jev: Lookups | null;
  training: Training | null;
  working: boolean;
  versions: VersionRow[];
}
export interface CheckLine {
  level: 'ok' | 'warn' | 'stop';
  title: string;
  text: string;
  next: { do: 'leave-out'; what: LeaveOut } | { do: 'add-source' } | null;
}
export interface VersionsPage {
  goal: Goal;
  working: boolean;
  versions: VersionRow[];
  changes: Change[];
  approval: boolean;
}
/** One time that somebody put a version live or asked for it, and what came of it. */
export interface Change {
  version: number;
  state: 'waiting' | 'live' | 'refused' | 'withdrawn';
  reason: string;
  person: string;
  mine: boolean;
  at: string;
  ended: string | null;
  decided: { person: string; at: string } | null;
  refusal: string | null;
}
export interface VersionPage extends VersionRow {
  goal: Goal;
  horizon: number;
  result: Omit<TrainResult, 'facts'>;
  dataset: Omit<Dataset, 'facts'>;
  facts: { label: string; from: string; kind: Fact['kind']; since: string | null }[];
  settings: { question: number; map: number; recipe: number };
  behind: boolean;
  sameRecipe: boolean;
  high: number;
  live: (Pick<VersionRow, 'number' | 'tenth'> & { split: TrainResult['split'] }) | null;
  changes: Change[];
  approval: boolean;
}

export const METHODS: Record<Method, string> = {
  boosted_trees: 'Gradient boosted trees',
  random_forest: 'Random forest',
  logistic_regression: 'Logistic regression',
};
export const QUALITY: Record<Quality, { name: string; tone: Tone }> = {
  too_few: { name: 'Too few to judge', tone: 'warn' },
  guessing: { name: 'No better than guessing', tone: 'bad' },
  weak: { name: 'Weak', tone: 'warn' },
  useful: { name: 'Useful', tone: 'info' },
  good: { name: 'Good', tone: 'ok' },
};
export const STAGES: Record<Stage, { name: string; tone?: Tone; icon: Icon }> = {
  candidate: { name: 'Not live', tone: 'info', icon: CircleDot },
  waiting: { name: 'Waiting for approval', tone: 'warn', icon: Clock },
  live: { name: 'Live', tone: 'ok', icon: CircleCheck },
  retired: { name: 'Was live', icon: History },
};
export function StageBadge({ stage }: { stage: Stage }) {
  const { name, ...how } = STAGES[stage];
  return <Badge {...how}>{name}</Badge>;
}

export function VersionTable({ versions, goal }: { versions: VersionRow[]; goal: Goal }) {
  const { to } = useHere();
  return (
    <Table<VersionRow>
      label="Versions"
      rows={versions}
      rowKey={(v) => String(v.number)}
      columns={[
        {
          title: 'Version',
          cell: (v) => (
            <>
              <Link className="link" href={to(`versions/${v.number}`)}>
                Version {v.number}
              </Link>
              {v.note && <div className="muted small wrap">{v.note}</div>}
            </>
          ),
        },
        {
          title: 'Status',
          cell: (v) => (
            <>
              <StageBadge stage={v.stage} />
              {v.replaceBy && v.stage !== 'retired' && (
                <div className="muted small">
                  {v.stage === 'live' ? 'Replace by' : 'Can go live until'} {day(v.replaceBy)}
                </div>
              )}
            </>
          ),
        },
        {
          title: 'Riskiest tenth',
          cell: (v) => `${number(v.tenth.found)} of ${number(v.tenth.rows)} really ${goal.question.past}`,
        },
        {
          title: 'Quality',
          cell: (v) => (
            <span className="row">
              <Badge tone={QUALITY[v.quality].tone}>{QUALITY[v.quality].name}</Badge>
              {v.low_confidence && <Badge tone="warn">Low confidence</Badge>}
            </span>
          ),
        },
        { title: 'Method', cell: (v) => METHODS[v.method] },
        { title: 'Trained', cell: (v) => `${day(v.at)}, ${v.person}` },
      ]}
    />
  );
}
