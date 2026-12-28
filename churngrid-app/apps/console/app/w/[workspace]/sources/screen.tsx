'use client';
import { can, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Empty, Message, Table } from '@churngrid/ui';
import { Database, Plus } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { AddSource, approvedIn } from '../../../../lib/add-source.tsx';
import { ask, type Refused } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { Foot, Title, useGuide } from '../../../../lib/setup.tsx';
import { KINDS, number, type SourceRow, STATUS } from '../../../../lib/sources.ts';
import { ago } from '../../../../lib/time.ts';

export function Screen() {
  const { organisation, workspace, goal, to: address } = useHere();
  const guide = useGuide();
  const at = useAt();
  const router = useRouter();
  const [sources, setSources] = useState<SourceRow[]>();
  const [problem, setProblem] = useState('');
  const [adding, setAdding] = useState(false);
  const [approved, setApproved] = useState<ReturnType<typeof approvedIn>>();
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    const back = approvedIn(query);
    if (!back) return;
    // Whoever has come that far in the setup guide goes on there
    if (!guide && goal.setup && goal.setup !== 'purpose') return router.replace(address(`setup?step=connect&${query}`));
    // It can be used once
    for (const name of ['connection', 'kind']) query.delete(name);
    history.replaceState(null, '', query.size > 0 ? `?${query}` : location.pathname);
    setApproved(back);
    setAdding(true);
  }, [guide, goal.setup, router, address]);
  const read = useCallback(
    () =>
      ask<{ sources: SourceRow[] }>(`${at}/sources`).then(
        (a) => {
          setSources(a.sources);
          setProblem('');
        },
        (e: Refused) => setProblem(e.message),
      ),
    [at],
  );
  useEffect(() => {
    read();
  }, [read]);
  const busy = sources?.some((s) => s.status === 'syncing');
  useEffect(() => {
    if (!busy) return;
    const again = setInterval(read, 1500);
    return () => clearInterval(again);
  }, [busy, read]);
  const why = can(organisation.role, 'build') ? undefined : whoCan('build');
  const add = (
    <Button kind="primary" icon={Plus} why={why} onClick={() => setAdding(true)}>
      Add a source
    </Button>
  );
  const to = (s: SourceRow) => `/w/${workspace.id}/sources/${s.id}`;
  return (
    <>
      <Title title="Sources" actions={guide && !sources?.length ? undefined : add}>
        Where the data comes from. Each sync keeps a dated copy, so any score can be traced to the rows behind it.
        {why && ' You can look at them here, but not change them.'}
      </Title>
      {problem && <Message tone="bad">{problem}</Message>}
      {!sources && !problem && <Moment />}
      {sources && (
        <Card flush={sources.length > 0}>
          {sources.length === 0 ? (
            <Empty
              icon={Database}
              title="No sources yet"
              actions={
                <Button kind="primary" why={why} onClick={() => setAdding(true)}>
                  Add your first source
                </Button>
              }
            >
              Connect a database, HubSpot, a Google sheet or an accounting system, or upload a spreadsheet or an export.
              Any table works, and ChurnGrid only ever reads it.
            </Empty>
          ) : (
            <Table<SourceRow>
              label="Sources"
              rows={sources}
              rowKey={(s) => s.id}
              onRow={(s) => router.push(to(s))}
              columns={[
                {
                  title: 'Source',
                  cell: (s) => (
                    <>
                      <Link className="link wrap" href={to(s)}>
                        {s.name}
                      </Link>
                      <div className="muted small wrap">
                        {KINDS[s.kind]}
                        {s.detail && `, ${s.detail}`}
                      </div>
                    </>
                  ),
                },
                { title: 'Status', cell: (s) => <Status source={s} /> },
                { title: 'Rows', number: true, cell: (s) => (s.rows === null ? '–' : number(s.rows)) },
                {
                  title: 'Tables',
                  cell: (s) => (
                    <span className="wrap">
                      {s.tables.slice(0, 4).join(', ')}
                      {s.tables.length > 4 && ` and ${s.tables.length - 4} more`}
                    </span>
                  ),
                },
                { title: 'Last sync', cell: (s) => (s.syncedAt ? ago(s.syncedAt) : 'Not yet') },
                { title: 'Copy', cell: (s) => (s.copy === null ? 'None yet' : `v${s.copy}`) },
              ]}
            />
          )}
        </Card>
      )}
      <AddSource
        open={adding}
        approved={approved}
        onClose={() => {
          setAdding(false);
          setApproved(undefined);
        }}
        added={(id) => (guide ? read() : router.push(`/w/${workspace.id}/sources/${id}`))}
      />
      {sources && (
        <Foot
          why={
            sources.some((s) => s.copy !== null)
              ? undefined
              : sources.length > 0
                ? busy
                  ? 'The first copy is being made'
                  : 'The copy failed. Open the source to see why'
                : 'Add a source first'
          }
        />
      )}
    </>
  );
}

export function Status({ source: s }: { source: Pick<SourceRow, 'status' | 'progress'> }) {
  const { tone, icon, words } = STATUS[s.status];
  return (
    <Badge tone={tone} icon={icon}>
      {words}
      {s.status === 'syncing' && s.progress > 0 && ` ${s.progress}%`}
    </Badge>
  );
}
