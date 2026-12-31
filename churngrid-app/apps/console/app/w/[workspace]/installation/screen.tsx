'use client';
import { can, type InstallationPage, isRelease, PARTS, type Part, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Code, Empty, Head, KeyValues, Message, Table } from '@churngrid/ui';
import { Lock, Refresh } from '@churngrid/ui/icons';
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

const STATES = { works: ['ok', 'Works'], look: ['warn', 'Needs a look'], fails: ['bad', 'Does not work'] } as const;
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

function Doing({ organisation }: { organisation: string }) {
  const { page, problem, busy, doing } = useLive<InstallationPage>(`/organisations/${organisation}/installation`);
  const again = (
    <Button icon={Refresh} busy={busy === 'look'} onClick={() => doing('look')}>
      Look again
    </Button>
  );
  if (!page)
    return (
      <>
        <Top actions={problem && again} />
        {problem ? <Message tone="bad">{problem}</Message> : <Moment />}
      </>
    );
  const { parts, backups, release } = page;
  const bad = parts.filter((p) => p.state === 'fails');
  const names = bad.map((p) => p.name).join(' ');
  const not = parts.filter((p) => p.state !== 'works').length;
  return (
    <>
      <Top actions={again} />
      {problem && <Message tone="bad">{problem}</Message>}
      {bad.map(({ name }) => (
        <Message key={name} tone="bad" title={`${PARTS[name].name}: does not work.`}>
          {MEANS[name]}
        </Message>
      ))}
      <Card
        title="Parts"
        about={not === 0 ? 'Every part works.' : `${not} of ${parts.length} ${not === 1 ? 'needs' : 'need'} attention.`}
        flush
      >
        <Table
          label="Every part"
          rows={parts}
          rowKey={(p) => p.name}
          columns={[
            {
              title: 'Part',
              cell: ({ name }) => (
                <>
                  <strong>{PARTS[name].name}</strong>
                  <div className="muted small">{PARTS[name].does}</div>
                </>
              ),
            },
            {
              title: 'Status',
              cell: ({ state, problem }) => (
                <>
                  <Badge tone={STATES[state][0]}>{STATES[state][1]}</Badge>
                  {problem && <div className="small">{problem}</div>}
                </>
              ),
            },
          ]}
        />
      </Card>
      {bad.length > 0 && (
        <Card title="What to do" about="On the machine, the first line shows why, and the second starts it again.">
          <Code language="bash">{`./churngrid logs --tail 50 ${names}\n./churngrid restart ${names}`}</Code>
        </Card>
      )}
      {!page.mail && (
        <Message tone="warn" title="There is no mail server.">
          Invitations, new passwords and notifications are not sent. On the machine, <code>./churngrid email</code> sets
          one up.
        </Message>
      )}
      <Card title="Backups" about="Once a month the whole database is built from them on the side, as a test.">
        {backups ? (
          <KeyValues
            items={[
              ['Last backup', backups.last ? ago(backups.last) : 'None yet'],
              ['You can go back to', backups.from ? `Any moment since ${moment(backups.from)}` : 'Nothing yet'],
              [
                'Last test',
                backups.drill ? (
                  <>
                    {ago(backups.drill.at)}{' '}
                    <Badge tone={backups.drill.ok ? 'ok' : 'bad'}>{backups.drill.ok ? 'Passed' : 'Failed'}</Badge>
                  </>
                ) : (
                  'Not yet. The first comes by itself after the first backup'
                ),
              ],
              ['Room for backups', backups.free ? `${size(backups.free.backups)} free` : 'Not known'],
              ['Room on the machine', backups.free ? `${size(backups.free.machine)} free` : 'Not known'],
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
