'use client';
import { Card, Empty, Head, Message } from '@churngrid/ui';
import { Database } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, type Refused } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import type { SourceRow } from '../../../../lib/sources.ts';

/** T5.4 fills this page. Until then it says what can be done, and what has not been built yet. */
export function Screen() {
  const { workspace } = useHere();
  const at = useAt();
  const [sources, setSources] = useState<SourceRow[]>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    ask<{ sources: SourceRow[] }>(`${at}/sources`).then(
      (a) => setSources(a.sources),
      (e: Refused) => setProblem(e.message),
    );
  }, [at]);
  const some = Boolean(sources?.length);
  return (
    <>
      <Head title="Overview">{workspace.about || 'Value at risk, and who to contact first.'}</Head>
      {problem && <Message tone="bad">{problem}</Message>}
      {!sources && !problem && <Moment />}
      {sources && (
        <Card>
          <Empty
            icon={Database}
            title={some ? 'Your data is here' : 'No data yet'}
            actions={
              <Link className="btn primary" href={`/w/${workspace.id}/sources`}>
                {some ? 'See your sources' : 'Add a source'}
              </Link>
            }
          >
            {some
              ? 'The next step is to say what each column means, in the data map. That has not been built yet.'
              : 'Start with a spreadsheet or an export that has one row for each client.'}
          </Empty>
        </Card>
      )}
    </>
  );
}
