'use client';
import { Card, Empty, Head, Message, Table, Tabs } from '@churngrid/ui';
import { History, Meter } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { keepFocus } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { capital, type OneScore, Risk, type ScoreOnePage } from '../../../../lib/scores.tsx';
import { moment } from '../../../../lib/time.ts';
import { Answer } from './answer.tsx';
import { Existing } from './existing.tsx';
import { empty, NewRecord } from './new-record.tsx';
import { WhatIf } from './what-if.tsx';

export function Screen() {
  return (
    <Suspense fallback={<Moment />}>
      <Score />
    </Suspense>
  );
}

function Score() {
  const { workspace } = useHere();
  const router = useRouter();
  const query = useSearchParams();
  const { page, problem, read } = useLive<ScoreOnePage>(`${useAt()}/score`);
  // Kept here, so that looking at another tab loses nothing
  const [typed, setTyped] = useState(empty);
  const [answers, setAnswers] = useState<{ existing?: OneScore; new?: OneScore }>({});
  const id = query.get('id') ?? '';
  const last = useRef(id);
  // The button that chose somebody else is gone by now
  useEffect(() => {
    if (last.current !== id) keepFocus();
    last.current = id;
  }, [id]);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { goal, live } = page;
  const { noun } = goal.question;
  const title = `Score one ${noun}`;
  const tab = query.get('tab') ?? 'existing';
  const go = (to: string, whom = '') =>
    router.replace(`/w/${workspace.id}/score?${new URLSearchParams({ tab: to, ...(whom ? { id: whom } : {}) })}`, {
      scroll: false,
    });
  if (live === null)
    return (
      <>
        <Head title={title} />
        {problem && <Message tone="bad">{problem}</Message>}
        <Card>
          <Empty
            icon={Meter}
            title="No version is live"
            actions={
              <Link className="btn" href={`/w/${workspace.id}/versions`}>
                See the versions
              </Link>
            }
          >
            Put a version live, and it can score a single {noun} at any time.
          </Empty>
        </Card>
      </>
    );
  const show = (what: 'existing' | 'new') => (answer: OneScore) => {
    setAnswers((all) => ({ ...all, [what]: answer }));
    read();
  };
  return (
    <>
      <Head title={title}>
        Ask version {live}, which is live, about one {noun} at any time. It works out the facts and the chance as it
        does for everyone.
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <Tabs
        label={title}
        value={['new', 'whatif'].includes(tab) ? tab : 'existing'}
        // Whoever was looked at in one is looked at in the other
        onChange={(to) => go(to, to === 'whatif' ? (answers.existing?.record ?? '') : '')}
        tabs={[
          {
            id: 'existing',
            title: `Existing ${noun}`,
            content: (
              <div className="cols">
                <Existing key={id} page={page} start={id} onAnswer={show('existing')} />
                <Answer key="existing" page={page} answer={answers.existing} />
              </div>
            ),
          },
          {
            id: 'new',
            title: 'New record',
            content: (
              <div className="cols">
                <NewRecord {...{ page, typed, setTyped }} onAnswer={show('new')} />
                <Answer key="new" page={page} answer={answers.new} entered />
              </div>
            ),
          },
          {
            id: 'whatif',
            title: 'What if',
            content: <WhatIf key={id} page={page} id={id} onWho={(whom) => go('whatif', whom)} />,
          },
        ]}
      />
      <Recent page={page} />
    </>
  );
}

function Recent({ page: { recent, bands, goal } }: { page: ScoreOnePage }) {
  return (
    <Card title="Asked for one at a time" about="The newest, from here and from other systems." flush>
      {recent.length === 0 ? (
        <Empty icon={History} title="None yet">
          Each answer is kept, with the version that gave it. A what-if is not.
        </Empty>
      ) : (
        <Table
          label="Newest single scores"
          rows={recent}
          rowKey={(r) => r.id}
          columns={[
            { title: capital(goal.question.noun), wide: true, cell: (r) => r.name ?? r.record ?? 'Without an ID' },
            { title: 'Chance', cell: (r) => <Risk {...r} bands={bands} /> },
            { title: 'Version', cell: (r) => r.version },
            { title: 'Asked by', cell: (r) => r.person },
            { title: 'When', cell: (r) => moment(r.at) },
          ]}
        />
      )}
    </Card>
  );
}
