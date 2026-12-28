import type {
  ActionKind,
  DriftResult,
  ForecastResult,
  ImpactResult,
  PastResult,
  Policy,
  Question,
} from '@churngrid/contract';
import { Card, Empty, Message } from '@churngrid/ui';
import { Branch } from '@churngrid/ui/icons';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { useHere } from './inside.tsx';

/** What the API says about looking back and ahead. Times arrive as text. */
export interface Look<T> {
  said: { day: string; version: number; result: T } | null;
  working: boolean;
  scoring: boolean;
  problem: string | null;
}
interface Named {
  record: string;
  name: string;
}
interface Common {
  goal: { id: string; question: Question };
  working: boolean;
}
export type Forecast = Omit<ForecastResult, 'large' | 'movers'> & {
  large: (Omit<NonNullable<ForecastResult['large']>, 'second'> & Named & { second: Named | null }) | null;
  movers: (ForecastResult['movers'][number] & Named)[];
};
export interface ForecastPage extends Common {
  live: number | null;
  look: Look<Forecast>;
  tested: { days: number; dates: { as_of: string; rows: number; expected: number; left: number }[] } | null;
}
export type Past = PastResult['runs'][number] & { day: string; version: number };
export interface MonitorPage extends Common {
  live: { number: number; age: number; horizon: number } | null;
  copied: string | null;
  dated: boolean;
  drift: Look<DriftResult>;
  past: Look<{ waiting: number; runs: Past[] }>;
  worth: { facts: string[]; age: number | null } | null;
  rules: Policy & { number: number; person: string; at: string };
  newer: number | null;
  training: boolean;
}
export type Impact = Omit<ImpactResult, 'compared'>;
export type Effect = Impact['all'];
export interface ImpactPage extends Common {
  live: number | null;
  dated: boolean;
  horizon: number;
  finished: number;
  copied: string | null;
  look: Look<Impact>;
  compared: (Named & {
    id: string;
    kind: ActionKind;
    on: string;
    chance: number;
    left: boolean;
    similar: number;
    similar_left: number;
  })[];
  found: number;
  size: number;
  seldom: { id: string; name: string; file: boolean } | null;
}

export function NoVersion({ children }: { children: ReactNode }) {
  const { workspace } = useHere();
  return (
    <Card>
      <Empty
        icon={Branch}
        title="No version is live"
        actions={
          <Link className="btn primary" href={`/w/${workspace.id}/versions`}>
            See the versions
          </Link>
        }
      >
        {children}
      </Empty>
    </Card>
  );
}

/** That a look is on its way, has failed, or is still about the version before. Nothing when all is well. */
export function LookState({ look, live, what }: { look: Look<unknown>; live: number; what: string }) {
  const { said, working, scoring, problem } = look;
  if (scoring)
    return (
      <div role="status">
        <Message tone="info" title="Everybody is being scored first.">
          Then ChurnGrid works on {what} for version {live} by itself.{' '}
          {said && 'Until then this page shows what was found before.'}
        </Message>
      </div>
    );
  if (working)
    return (
      <div role="status">
        <Message tone="info" title={`Working on ${what}.`}>
          This can take a few minutes. {said && 'Until then this page shows what was found before.'}
        </Message>
      </div>
    );
  if (problem)
    return (
      <Message tone="bad" title={`The last work on ${what} did not finish.`}>
        {problem} It is tried again after the next scoring run. {said && 'This page still shows what was found before.'}
      </Message>
    );
  if (!said)
    return (
      <Message tone="info" title="Nothing here yet.">
        ChurnGrid works on {what} after each scoring run, and everybody is scored at least once a day.
      </Message>
    );
  if (said.version !== live)
    return (
      <Message tone="info">
        This is still by version {said.version}. Version {live} is live, and its results follow once everybody is scored
        with it.
      </Message>
    );
  return null;
}
