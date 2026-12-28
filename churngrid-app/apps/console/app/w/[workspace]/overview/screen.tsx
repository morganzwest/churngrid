'use client';
import { can } from '@churngrid/contract';
import { Card, Empty, Head, Message } from '@churngrid/ui';
import { Database } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, type Refused } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import type { MapPage } from '../../../../lib/map.ts';
import type { SourceRow } from '../../../../lib/sources.ts';

/** T5.4 fills this page. Until then it says what can be done, and what has not been built yet. */
export function Screen() {
  const { workspace, organisation } = useHere();
  const at = useAt();
  const [found, setFound] = useState<{ sources: SourceRow[]; copied: boolean; mapped: boolean }>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    Promise.all([ask<{ sources: SourceRow[] }>(`${at}/sources`), ask<MapPage>(`${at}/map`)]).then(
      ([{ sources }, { version, tables }]) =>
        setFound({ sources, copied: tables.length > 0, mapped: Boolean(version) }),
      (e: Refused) => setProblem(e.message),
    );
  }, [at]);
  const next = found?.mapped
    ? {
        title: 'Your columns are mapped',
        text: `The recipe turns the tables into facts about each client. Look through its steps${can(organisation.role, 'build') ? ', and switch off what you do not want' : ''}. Training a model on them has not been built yet.`,
        to: 'recipe',
        go: 'Open the recipe',
      }
    : found?.sources.length && !found.copied
      ? {
          title: 'Nothing has been copied yet',
          text: 'Once the first copy of your source has been made, you can say what each column means.',
          to: 'sources',
          go: 'See your sources',
        }
      : found?.sources.length
        ? {
            title: 'Your data is here',
            text: 'The next step is to say what each column means, in the data map.',
            to: 'map',
            go: 'Open the data map',
          }
        : {
            title: 'No data yet',
            text: 'Start with a database, a spreadsheet or an export that has one row for each client.',
            to: 'sources',
            go: 'Add a source',
          };
  return (
    <>
      <Head title="Overview">{workspace.about || 'Value at risk, and who to contact first.'}</Head>
      {problem && <Message tone="bad">{problem}</Message>}
      {!found && !problem && <Moment />}
      {found && (
        <Card>
          <Empty
            icon={Database}
            title={next.title}
            actions={
              <Link className="btn primary" href={`/w/${workspace.id}/${next.to}`}>
                {next.go}
              </Link>
            }
          >
            {next.text}
          </Empty>
        </Card>
      )}
    </>
  );
}
