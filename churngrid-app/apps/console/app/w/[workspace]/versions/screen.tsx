'use client';
import { Card, Empty, Head, Message } from '@churngrid/ui';
import { Branch } from '@churngrid/ui/icons';
import Link from 'next/link';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { WhatWasLive } from '../../../../lib/going-live.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { type VersionsPage, VersionTable } from '../../../../lib/models.tsx';

export function Screen() {
  const { to } = useHere();
  const { page, problem, read } = useLive<VersionsPage>(useOf()('versions'));
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { goal, versions, changes, approval } = page;
  const train = (words: string) => (
    <Link className="btn primary" href={to('train')}>
      {words}
    </Link>
  );
  return (
    <>
      <Head
        title="Versions"
        actions={
          versions.length > 0 && (
            <>
              {versions.length > 1 && (
                <Link className="btn" href={to('versions/compare')}>
                  Compare
                </Link>
              )}
              {train('Train a new version')}
            </>
          )
        }
      >
        Every model trained for this question. A version never changes once it is made, and an old one can go live
        again.
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <Card flush={versions.length > 0}>
        {versions.length > 0 ? (
          <VersionTable versions={versions} goal={goal} />
        ) : (
          <Empty icon={Branch} title="No versions yet" actions={train('Go to training')}>
            Each training makes a version that never changes. You choose which one is live.
          </Empty>
        )}
      </Card>
      {versions.length > 0 && <WhatWasLive {...{ changes, approval, read }} />}
    </>
  );
}
