'use client';
import { Badge, Card, Dropdown, Empty, Head, Message, Pager, Table } from '@churngrid/ui';
import { History } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { LineageCard } from '../../../../lib/lineage.tsx';
import { useLive } from '../../../../lib/live.ts';
import type { Version } from '../../../../lib/map.ts';
import { many } from '../../../../lib/sources.ts';
import { moment } from '../../../../lib/time.ts';

/** Each opens where it can be compared and restored. The rules have one place, where they are read and changed. */
const KINDS = {
  model: { name: 'Trained version', at: (n: number) => `versions/${n}` },
  map: { name: 'Data map', at: (n: number) => `map?version=${n}` },
  recipe: { name: 'Recipe', at: (n: number) => `recipe?version=${n}` },
  question: { name: 'Question', at: (n: number) => `settings?kind=question&version=${n}` },
  bands: { name: 'Risk bands', at: (n: number) => `settings?kind=bands&version=${n}` },
  policy: { name: 'Retraining rules', at: () => 'monitor' },
};
type Kind = keyof typeof KINDS;
type Saved = Version & { kind: Kind; fingerprint: string; now: boolean };
const SIZE = 15;

/** Every version of every setting and of the model, and what is behind the scores (FR-100 to FR-102). */
export function Screen() {
  const { to } = useHere();
  const asked = useSearchParams();
  const [run, record] = [asked.get('run'), asked.get('record')];
  const { page, problem } = useLive<{ saved: Saved[] }>(useOf()('history'));
  const kind = asked.get('show') ?? '';
  const known = Object.hasOwn(KINDS, kind);
  const saved = page?.saved.filter((s) => !known || s.kind === kind) ?? [];
  const at = Math.min(
    Math.max(0, Math.trunc(Number(asked.get('page'))) || 0),
    Math.max(0, Math.ceil(saved.length / SIZE) - 1),
  );
  const look = (change: { show?: string; page?: string }) => {
    const query = new URLSearchParams([...asked].filter(([name]) => name !== 'question' && name !== 'page'));
    for (const [name, value] of Object.entries(change)) query.set(name, value);
    history.replaceState(null, '', to(`history?${query}`));
  };
  return (
    <>
      <Head
        title="History"
        above={record && <Link href={to(`clients/one?id=${encodeURIComponent(record)}`)}>Back to {record}</Link>}
      >
        Every saved version of every setting, and every trained version. Nothing is overwritten. Open a setting to
        compare or restore it, which makes a new version. Open a trained version to go back to it.
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <LineageCard
        key={run}
        run={run ?? undefined}
        actions={
          run && (
            <Link className="btn sm" href={to('history')}>
              Show the newest
            </Link>
          )
        }
      />
      <Card
        title="Every version"
        about="A fingerprint is worked out from everything that is in a version. Two with the same one are the same."
        flush
        actions={
          <Dropdown
            label="Show"
            options={[
              { value: '', label: 'Everything' },
              ...Object.entries(KINDS).map(([value, { name }]) => ({ value, label: name })),
            ]}
            value={known ? kind : ''}
            onChange={(show) => look({ show })}
          />
        }
      >
        <p className="sr" role="status">
          {page && `${many(saved.length, 'version')} found`}
        </p>
        {!page ? (
          !problem && <Moment />
        ) : saved.length === 0 ? (
          <Empty
            icon={History}
            title={kind === 'model' ? 'No trained version yet' : 'Nothing saved yet'}
            actions={
              <Link className="btn" href={to(kind === 'model' ? 'train' : 'map')}>
                {kind === 'model' ? 'Go to training' : 'Open the data map'}
              </Link>
            }
          >
            {kind === 'model'
              ? 'Each training adds one here.'
              : 'It is listed here once a data map has been saved. The recipe follows from that.'}
          </Empty>
        ) : (
          <>
            <Table<Saved>
              label="Versions and what changed in them"
              rows={saved.slice(at * SIZE, (at + 1) * SIZE)}
              rowKey={(s) => `${s.kind} ${s.number}`}
              columns={[
                {
                  title: 'Version',
                  cell: (s) => (
                    <span className="row">
                      <Link className="link nowrap" href={to(KINDS[s.kind].at(s.number))}>
                        {s.kind === 'model' ? 'Version ' : `${KINDS[s.kind].name} v`}
                        {s.number}
                      </Link>
                      {s.now && <Badge tone="ok">{s.kind === 'model' ? 'Live' : 'In use'}</Badge>}
                    </span>
                  ),
                },
                { title: 'What changed', wide: true, cell: (s) => <span className="wrap">{s.note || 'Trained'}</span> },
                { title: 'When', cell: (s) => moment(s.at) },
                { title: 'Who', cell: (s) => s.person },
                { title: 'Fingerprint', cell: (s) => <code title={s.fingerprint}>{s.fingerprint.slice(0, 12)}</code> },
              ]}
            />
            <Pager page={at} size={SIZE} total={saved.length} onPage={(page) => look({ page: String(page) })} />
          </>
        )}
      </Card>
    </>
  );
}
