'use client';
import { can, type InstallationPage, PARTS } from '@churngrid/contract';
import { Card, Message } from '@churngrid/ui';
import { useEffect } from 'react';
import { useLive } from './live.ts';
import type { Organisation } from './organisations.tsx';

const EVERY = 10_000;

/**
 * In place of the workspaces after ChurnGrid went back to a backup, until that was compared with what happened since
 * (issue 3). It looks again by itself, and goes away with the answer that opens them.
 */
export function Comparing({ organisations, read }: { organisations: Organisation[]; read: () => Promise<unknown> }) {
  useEffect(() => {
    const again = setInterval(read, EVERY);
    return () => clearInterval(again);
  }, [read]);
  const runs = organisations.find((o) => o.runs && can(o.role, 'installation'));
  return (
    <>
      <Message tone="warn" title="ChurnGrid went back to an earlier backup.">
        It still compares that with what happened since, such as who was removed or erased. Your workspaces open by
        themselves once that is done, which takes a few minutes.
        {!runs && ' If it goes on for longer, tell whoever runs ChurnGrid.'}
      </Message>
      {runs && <Parts organisation={runs.id} />}
    </>
  );
}

/** What does not run, and why, for an Owner of the organisation that looks after the installation. */
function Parts({ organisation }: { organisation: string }) {
  const { page, problem, read } = useLive<InstallationPage>(`/organisations/${organisation}/installation`);
  useEffect(() => {
    const again = setInterval(read, EVERY);
    return () => clearInterval(again);
  }, [read]);
  if (problem) return <Message tone="bad">{problem}</Message>;
  const waits = page?.parts.filter((p) => p.state !== 'works') ?? [];
  if (waits.length === 0) return null;
  return (
    <Card
      title="What does not work yet"
      about="If it goes on for longer, “After a restore” in docs/RUNNING.md says what to do."
      flush
    >
      <ul className="list">
        {waits.map(({ name, problem }) => (
          <li key={name}>
            <div className="grow">
              <strong>{PARTS[name].name}</strong>
              {problem && <div className="muted small">{problem}</div>}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
