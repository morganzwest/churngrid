import { Button, Card, Dialog, Empty, Flow, LinkButton, Message, Table } from '@churngrid/ui';
import { Clock } from '@churngrid/ui/icons';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import { Moment } from './frame.tsx';
import { useOf } from './goals.tsx';
import { useHere } from './inside.tsx';
import { useLive } from './live.ts';
import type { Version } from './map.ts';
import { many, number } from './sources.ts';
import { day, moment } from './time.ts';

interface TableRead {
  table: string;
  source: { id: string; name: string };
  state: 'here' | 'removed' | 'deleted';
  copies: { number: number; at: string; rows: number; fingerprint: string }[];
  sent: number;
}
type Print = Version & { fingerprint: string };
interface Lineage {
  run:
    | (Pick<Print, 'at' | 'person' | 'fingerprint'> & { id: string; records: number; copies: TableRead[] | null })
    | null;
  version: Print;
  dataset: { fingerprint: string; at: string; rows: number; records: number };
  recipe: Print;
  map: Print;
  copies: TableRead[];
}

/**
 * The way from the copies of the data to a version, and to the scores of one run (FR-101). Every step opens exactly what
 * was used, also when there is a newer one by now.
 */
export function LineageOf({ version }: { version: number }) {
  const { page, problem } = useLineage({ number: String(version) });
  if (page?.lineage) return <Steps {...page.lineage} />;
  return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
}
/** Behind one scoring run, or behind the newest. */
export function LineageCard({ run, actions }: { run: string | undefined; actions: ReactNode }) {
  const { goal, to } = useHere();
  const { page, problem } = useLineage(run ? { run } : {});
  const found = page?.lineage;
  return (
    <Card
      title={
        !run
          ? 'Behind the newest scores'
          : `Behind ${found?.run ? `the scores of ${moment(found.run.at)}` : 'these scores'}`
      }
      about="Exactly what made them, back to the copies of your data."
      actions={actions}
    >
      {problem ? (
        <Message tone="bad">{problem}</Message>
      ) : !page ? (
        <Moment />
      ) : found ? (
        <Steps {...found} />
      ) : page.working ? (
        <p role="status">The first scores are being worked out. They appear here by themselves.</p>
      ) : (
        <Empty
          icon={Clock}
          title="No scores yet"
          actions={
            <Link className="btn" href={to(goal.versions > 0 ? 'versions' : 'train')}>
              {goal.versions > 0 ? 'See the versions' : 'Go to training'}
            </Link>
          }
        >
          Once a version is live, this leads from its scores back to the exact rows behind them.
        </Empty>
      )}
    </Card>
  );
}
const useLineage = (of: Record<string, string>) =>
  useLive<{ lineage: Lineage | null; working: boolean }>(useOf()('history/lineage', of));

function Steps({ run, version, dataset, recipe, map, copies }: Lineage) {
  const { goal, to } = useHere();
  const { noun, nouns } = goal.question;
  const [open, setOpen] = useState<{ table: TableRead; why: string }>();
  const sent = run?.copies?.reduce((all, t) => all + t.sent, 0) ?? 0;
  const read = [
    ...copies.map((table) => ({ table, why: 'To learn from' })),
    ...(run?.copies ?? []).map((table) => ({ table, why: 'To score' })),
  ];
  return (
    <div className="stack">
      <Flow
        link={Link}
        steps={[
          { name: 'Copies', what: many(copies.length, 'table'), note: 'Listed below' },
          {
            name: 'Data map',
            what: `Version ${map.number}`,
            note: short(map.note),
            href: to(`map?version=${map.number}`),
          },
          {
            name: 'Recipe',
            what: `Version ${recipe.number}`,
            note: short(recipe.note),
            href: to(`recipe?version=${recipe.number}`),
          },
          {
            name: 'Dataset',
            what: `${number(dataset.rows)} rows`,
            note: `From ${many(dataset.records, noun, nouns)}, ${moment(dataset.at)}`,
          },
          {
            name: 'Trained version',
            what: `Version ${version.number}`,
            note: short(version.note) || moment(version.at),
            ...(run && { href: to(`versions/${version.number}`) }),
          },
          ...(run ? [{ name: 'Scores', what: many(run.records, 'score'), note: moment(run.at) }] : []),
        ]}
      />
      <Table
        label="The copies that were read"
        dense
        rows={read}
        rowKey={(r) => `${r.why} ${r.table.source.id} ${r.table.table}`}
        columns={[
          { title: 'Table', cell: (r) => <strong className="wrap">{r.table.table}</strong> },
          {
            title: 'Source',
            cell: ({ table: { source, state } }) =>
              state === 'here' ? (
                <Link className="link wrap" href={to(`sources/${source.id}`)}>
                  {source.name}
                </Link>
              ) : (
                <span className="wrap">
                  {source.name}, {state === 'removed' ? 'source removed' : 'copies deleted'}
                </span>
              ),
          },
          { title: 'Used', cell: (r) => r.why },
          {
            title: 'Copies',
            cell: (r) => (
              <LinkButton onClick={() => setOpen(r)}>
                {many(r.table.copies.length, 'copy', 'copies')}
                <span className="sr"> of {r.table.table}</span>
              </LinkButton>
            ),
          },
        ]}
      />
      {sent > 0 && (
        <p className="hint">
          Other systems had sent something about {many(sent, noun, nouns)}, and it was scored with the newest copy. It
          is only kept until a copy has the record, so it is not listed here.
        </p>
      )}
      {run && !run.copies && (
        <p className="hint">
          This run is older than the list of what each run read. It read the newest copies there were.
        </p>
      )}
      <details className="more">
        <summary>Fingerprints</summary>
        <Table
          label="Fingerprints"
          dense
          rows={[
            ['Data map', map.fingerprint],
            ['Recipe', recipe.fingerprint],
            ['Dataset', dataset.fingerprint],
            ['Model', version.fingerprint],
            ...(run ? [['Scores', run.fingerprint]] : []),
          ]}
          rowKey={([name = '']) => name}
          columns={[
            { title: 'What', cell: ([name]) => name },
            { title: 'Fingerprint', wide: true, cell: ([, print]) => <code className="wrap">{print}</code> },
          ]}
        />
      </details>
      <Dialog
        open={open !== undefined}
        onClose={() => setOpen(undefined)}
        wide
        title={open ? `Copies of ${open.table.table}` : ''}
        about={
          open?.table.state === 'deleted'
            ? 'The source was removed and its copies are deleted. This is what they were.'
            : 'Exactly these were read. A copy that held nothing new is not listed.'
        }
        footer={<Button onClick={() => setOpen(undefined)}>Close</Button>}
      >
        {open && (
          <Table
            label={`Copies of ${open.table.table}`}
            dense
            rows={[...open.table.copies].reverse()}
            rowKey={(c) => String(c.number)}
            columns={[
              { title: 'Copy', cell: (c) => `v${c.number}` },
              { title: 'Made', cell: (c) => day(c.at) },
              { title: 'Rows', number: true, cell: (c) => number(c.rows) },
              { title: 'Fingerprint', wide: true, cell: (c) => <code className="wrap">{c.fingerprint}</code> },
            ]}
          />
        )}
      </Dialog>
    </div>
  );
}
/** A note can be as long as a paragraph. All of it is where the step leads. */
const short = (note: string) => (note.length > 60 ? `${note.slice(0, 57).trimEnd()}…` : note);
