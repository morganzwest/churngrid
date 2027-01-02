'use client';
import { can, type InstallationPage, isRelease, PARTS, type Part, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Code, Empty, Head, KeyValues, Message, Table } from '@churngrid/ui';
import { Lock, Refresh } from '@churngrid/ui/icons';
import { useEffect } from 'react';
import { CameBack } from '../../../../lib/came-back.tsx';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { size } from '../../../../lib/sources.ts';
import { ago, day, moment } from '../../../../lib/time.ts';

export function Screen() {
  const { organisation } = useHere();
  if (organisation.runs && can(organisation.role, 'installation')) return <Doing organisation={organisation.id} />;
  return (
    <>
      <Top />
      <CameBack />
      <Card>
        {organisation.runs ? (
          <Empty icon={Lock} title="Your role cannot open this">
            {whoCan('installation')}
          </Empty>
        ) : (
          <Empty icon={Lock} title="This belongs to whoever runs ChurnGrid">
            Your organisation shares an installation that somebody else looks after. Ask them if something does not
            work.
          </Empty>
        )}
      </Card>
    </>
  );
}
function Top({ actions }: { actions?: React.ReactNode }) {
  return (
    <Head title="Installation" actions={actions}>
      Whether every part of ChurnGrid works, when the last backup was made, and which release runs.
    </Head>
  );
}

const STATES = {
  works: ['ok', 'Works'],
  starts: ['info', 'Starting'],
  look: ['warn', 'Needs a look'],
  fails: ['bad', 'Does not work'],
} as const;
/** What it means for people when a part does not work. */
const MEANS: Record<Part['name'], string> = {
  postgres: 'Almost nothing works without it.',
  storage: 'Copies, training and reports wait until it does. So do the backups.',
  worker: 'Syncs, scoring runs, email and webhooks wait until it does. Scores and pages still work.',
  engine: 'Training, scoring and data health wait until it does.',
  reader: 'New files and syncs wait until it does.',
  guard: 'Nothing can reach a source, a mail server or a webhook until it does.',
  backup: 'If the machine were lost now, everything since the last backup would be lost with it.',
};
const broken = ({ name }: Part, { backups }: InstallationPage) => {
  if (name !== 'backup') return `${PARTS[name].name}: does not work.`;
  if (!backups?.last) return 'There is no backup yet.';
  return backups.drill && !backups.drill.ok ? 'The backups may not be usable.' : 'Backups may have stopped.';
};
const free = (bytes: number | null | undefined) => (typeof bytes === 'number' ? `${size(bytes)} free` : 'Not known');

function Doing({ organisation }: { organisation: string }) {
  const { page, problem, busy, read, doing } = useLive<InstallationPage>(`/organisations/${organisation}/installation`);
  useEffect(() => {
    const again = setInterval(read, 60_000);
    return () => clearInterval(again);
  }, [read]);
  const again = (
    <Button icon={Refresh} busy={busy === 'look'} onClick={() => doing('look')}>
      Look again
    </Button>
  );
  const refused = problem && (
    <Message tone="bad" title={problem}>
      If it stays like this, <code>./churngrid check</code> on the machine shows which part does not work.
    </Message>
  );
  if (!page)
    return (
      <>
        <Top actions={refused && again} />
        {refused || <Moment />}
      </>
    );
  const { parts, backups, release } = page;
  const bad = parts.filter((p) => p.state === 'fails');
  const names = bad.map((p) => p.name).join(' ');
  const not = parts.filter((p) => p.state === 'fails' || p.state === 'look').length;
  const starting = parts.some((p) => p.state === 'starts');
  const rows = [
    ...parts.map(({ name, state, problem }) => ({ key: name, ...PARTS[name], badge: STATES[state], problem })),
    {
      key: 'mail',
      name: 'Email',
      does: 'Invitations, new passwords and notifications',
      badge: page.mail ? (['ok', 'Set up'] as const) : (['warn', 'Not set up'] as const),
      problem: page.mail ? null : 'Nothing is sent. On the machine, ./churngrid email sets it up.',
    },
  ];
  return (
    <>
      <Top actions={again} />
      {refused}
      <CameBack />
      {bad.map((part) => (
        <Message key={part.name} tone="bad" title={broken(part, page)}>
          {MEANS[part.name]}
        </Message>
      ))}
      <Card
        title="Parts"
        about={
          not > 0
            ? `${not} of ${parts.length} ${not === 1 ? 'needs' : 'need'} attention.`
            : starting
              ? 'Every part works or is starting.'
              : 'Every part works.'
        }
        flush
      >
        <Table
          label="Every part"
          rows={rows}
          rowKey={(r) => r.key}
          columns={[
            {
              title: 'Part',
              cell: ({ name, does }) => (
                <>
                  <strong>{name}</strong>
                  <div className="muted small">{does}</div>
                </>
              ),
            },
            {
              title: 'Status',
              wide: true,
              cell: ({ badge, problem }) => (
                <>
                  <Badge tone={badge[0]}>{badge[1]}</Badge>
                  {problem && <div className="small">{problem}</div>}
                </>
              ),
            },
          ]}
        />
      </Card>
      <p className="muted small" role="status">
        Last looked on {moment(page.at)}. This page looks again every minute.
      </p>
      {bad.length > 0 && (
        <Card
          title="What to do"
          about="In a terminal on the machine, in the folder churngrid-app. If somebody else looks after it, tell them what stands here."
        >
          <div className="stack">
            <p>If the status above says what to do, do that. Otherwise this shows what went wrong:</p>
            <Code language="bash">{`./churngrid logs --tail 50 ${names}`}</Code>
            <p>And this starts it again:</p>
            <Code language="bash">{`./churngrid restart ${names}`}</Code>
            <p className="muted small">
              “What to watch” and “When something goes wrong” in docs/RUNNING.md say more, also about a test of the
              backups that failed.
            </p>
          </div>
        </Card>
      )}
      <Card title="Backups" about="Once a month the whole database is built from them on the side, as a test.">
        {backups ? (
          <KeyValues
            items={[
              ['Last backup', backups.last ? ago(backups.last) : 'None yet'],
              [
                'Backups go back to',
                backups.from
                  ? moment(backups.from)
                  : backups.last
                    ? 'Not known, because their folder cannot be read'
                    : 'Nothing yet',
              ],
              [
                'Last test',
                backups.drill ? (
                  <>
                    {ago(backups.drill.at)}{' '}
                    <Badge tone={backups.drill.ok ? 'ok' : 'bad'}>{backups.drill.ok ? 'Passed' : 'Failed'}</Badge>
                  </>
                ) : backups.last && !backups.from ? (
                  'Not known, because their folder cannot be read'
                ) : (
                  'Not yet. The first comes by itself after the first backup'
                ),
              ],
              ['Room for backups', free(backups.free.backups)],
              ['Room on the machine', free(backups.free.machine)],
            ]}
          />
        ) : (
          <p className="muted">Nothing is known about them yet.</p>
        )}
      </Card>
      <Card title="Release" about="Moving to a new one is done on the machine, by whoever looks after it.">
        <div className="stack">
          <KeyValues
            items={[
              [
                'Runs now',
                release ? (
                  <>
                    <strong>{isRelease(release) ? release : `Between two releases, at ${release}`}</strong>
                    {page.since && `, since ${day(page.since)}`}
                  </>
                ) : (
                  'Not known, because it was built by hand'
                ),
              ],
            ]}
          />
          <p>
            This makes sure of a backup, moves to the next release, checks that everything works, and goes back by
            itself if anything fails:
          </p>
          <Code language="bash">./churngrid update</Code>
          <p className="muted small">
            ChurnGrid does not look for new releases by itself, because it asks nobody outside about your installation.
          </p>
        </div>
      </Card>
    </>
  );
}
