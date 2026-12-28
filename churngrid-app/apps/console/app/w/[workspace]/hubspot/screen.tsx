'use client';
import { can, HUBSPOT_KINDS, HUBSPOT_RECORDS, HUBSPOT_SCOPES, type HubSpotRecord, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Empty, Head, Menu, Message, Table, useToast } from '@churngrid/ui';
import { Ellipsis, Flow, Link as LinkIcon, Plus, X } from '@churngrid/ui/icons';
import { useCallback, useEffect, useState } from 'react';
import { ask, type Refused } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { type HubSpotMap, type HubSpotQuestion, MapRecord } from '../../../../lib/hubspot-map.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useQuestion } from '../../../../lib/question.tsx';
import { day } from '../../../../lib/time.ts';

interface Page {
  app: boolean;
  connection: {
    account: string;
    portal: number;
    person: string;
    at: string;
    state: 'working' | 'waiting' | 'ended';
  } | null;
  maps: HubSpotMap[];
  goals: HubSpotQuestion[];
}

export function Screen() {
  const { me, organisation, workspace } = useHere();
  const say = useToast();
  const at = `/organisations/${organisation.id}/workspaces/${workspace.id}/hubspot`;
  const [page, setPage] = useState<Page>();
  const [problem, setProblem] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [stays, setStays] = useState(false);
  const [mapping, setMapping] = useState<{ was?: HubSpotMap }>();
  const { consider, dialog } = useQuestion();
  const why = can(organisation.role, 'keys') ? undefined : whoCan('keys');
  const read = useCallback(
    () =>
      ask<Page>(at).then(
        (found) => {
          setPage(found);
          setProblem('');
        },
        (e: Refused) => setProblem(e.message),
      ),
    [at],
  );
  useEffect(() => {
    read();
  }, [read]);
  useEffect(() => {
    // Somebody who goes back from HubSpot may find this page as they left it
    const back = () => setLeaving(false);
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);

  const connect = async () => {
    setLeaving(true);
    try {
      location.assign((await ask<{ address: string }>(`${at}/connect`, {}, me.token)).address);
    } catch (e) {
      setLeaving(false);
      say((e as Refused).message, 'bad');
      await read();
    }
  };
  const disconnect = () =>
    consider({
      title: open ? 'Disconnect HubSpot?' : 'Forget this connection?',
      about: !open
        ? 'It has ended already, and its tokens are gone. Your record types stay here.'
        : 'ChurnGrid deletes its tokens at once and removes its app from your HubSpot account. HubSpot emails the administrators there. Your record types stay here, in case you connect again.',
      yes: open ? 'Disconnect' : 'Forget',
      danger: true,
      work: async () => {
        const { removed } = await ask<{ removed: boolean }>(`${at}/disconnect`, {}, me.token);
        setStays(!removed);
        say(open ? 'HubSpot disconnected' : 'Connection forgotten');
        await read();
      },
    });
  const drop = ({ record }: HubSpotMap) =>
    consider({
      title: `Stop using ${HUBSPOT_RECORDS[record].many.toLowerCase()} from HubSpot?`,
      about: `${HUBSPOT_RECORDS[record].many} no longer answer a question here. Nothing changes in HubSpot.`,
      yes: 'Stop using',
      work: async () => {
        await ask(`${at}/maps/remove`, { record }, me.token);
        say(`${HUBSPOT_RECORDS[record].many} no longer answer a question`);
        await read();
      },
    });

  const { connection, maps = [], goals = [] } = page ?? {};
  const open = connection && connection.state !== 'ended';
  const free = HUBSPOT_KINDS.filter((kind) => !maps.some((m) => m.record === kind));
  const go = (
    <Button kind="primary" why={why} busy={leaving} onClick={connect}>
      {leaving ? 'Opening HubSpot' : connection ? 'Connect again' : 'Connect HubSpot'}
    </Button>
  );
  const add = (kind: 'primary' | 'plain') => (
    <Button kind={kind} icon={Plus} why={why} onClick={() => setMapping({})}>
      Add a record type
    </Button>
  );
  return (
    <>
      <Head
        title="HubSpot"
        actions={
          connection && (
            <Menu
              button={{ icon: Ellipsis, label: 'More' }}
              items={[
                {
                  label: open ? 'Disconnect HubSpot' : 'Forget this connection',
                  icon: X,
                  onSelect: disconnect,
                  why,
                },
              ]}
            />
          )
        }
      >
        {open
          ? `Connected to ${connection.account} (account ${connection.portal}) by ${connection.person} on ${day(connection.at)}.`
          : 'Say which question each type of HubSpot record answers.'}
        {why && ' You can look at it here, but not change it.'}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      {!page && !problem && <Moment />}
      {stays && !connection && (
        <Message tone="warn" title="Remove the app in HubSpot too.">
          ChurnGrid could not remove its app there, so it may still be listed. ChurnGrid can no longer use it. In
          HubSpot, go to the settings, then “Connected apps”, and uninstall ChurnGrid. Do it now, because this message
          is not shown again.
        </Message>
      )}
      {connection?.state === 'ended' && (
        <Message tone="warn" title={`The connection to ${connection.account} has ended.`} actions={go}>
          HubSpot no longer accepts it. The app may have been removed there. ChurnGrid has deleted its tokens, and your
          record types stay here.
        </Message>
      )}
      {open && !page?.app && (
        <Message tone="warn" title="This installation no longer has its HubSpot app.">
          Tell whoever runs ChurnGrid. The connection ends unless its settings are put back.
        </Message>
      )}
      {page?.app && connection?.state === 'waiting' && (
        <Message tone="warn" title="ChurnGrid cannot renew its access to HubSpot.">
          It tries again every few minutes. If this is still here in an hour, tell whoever runs ChurnGrid.
        </Message>
      )}
      {page && !page.app && !connection && (
        <Card>
          <Empty icon={Flow} title="HubSpot is not set up here">
            Whoever runs this installation of ChurnGrid has to make its app at HubSpot first. The folder{' '}
            <code>hubspot-app</code> in the code says how.
          </Empty>
        </Card>
      )}
      {page?.app && !connection && (
        <Card title="Connect your HubSpot account" about="ChurnGrid is a HubSpot app, so nobody copies keys around.">
          <div className="stack sm">
            <p>
              You approve the app in HubSpot, and it asks only for the permissions listed below. Then you come back
              here, and say which record type answers which question.
            </p>
            <div className="row">{go}</div>
          </div>
          <details className="more">
            <summary>Permissions it asks for</summary>
            <p className="muted small">
              Saving to HubSpot and answering workflows are not built yet. ChurnGrid asks for them now, so that you do
              not have to approve it twice.
            </p>
            <Table
              label="Permissions"
              dense
              rows={Object.entries(HUBSPOT_SCOPES)}
              rowKey={([scope]) => scope}
              columns={[
                { title: 'Allows ChurnGrid to', cell: ([, allows]) => allows },
                { title: 'Name in HubSpot', cell: ([scope]) => <code>{scope}</code>, wide: true },
              ]}
            />
          </details>
        </Card>
      )}
      {(open || maps.length > 0) && (
        <Card
          title="Which record answers which question"
          about="The type of a HubSpot record finds the question, and its ID finds the record. For now this is only kept: scoring from HubSpot is not built yet."
          actions={open && maps.length > 0 && free.length > 0 && add('plain')}
          flush
        >
          {maps.length === 0 ? (
            <Empty icon={LinkIcon} title="Nothing set up yet" actions={add('primary')}>
              Choose a record type and the question it answers.
            </Empty>
          ) : (
            <Table<HubSpotMap>
              label="Record types"
              rows={HUBSPOT_KINDS.flatMap((kind) => maps.find((m) => m.record === kind) ?? [])}
              rowKey={(m) => m.record}
              columns={[
                { title: 'HubSpot record', cell: (m) => <strong>{HUBSPOT_RECORDS[m.record].one}</strong> },
                { title: 'Question', cell: (m) => goals.find((g) => g.id === m.goal)?.name },
                { title: 'Found by', cell: (m) => <code className="wrap">{m.property}</code> },
                {
                  title: 'Live version',
                  cell: (m) => {
                    const live = goals.find((g) => g.id === m.goal)?.live;
                    return live ? `Version ${live}` : <Badge tone="warn">None live</Badge>;
                  },
                },
                {
                  title: 'Change',
                  actions: true,
                  cell: (m) => {
                    const which = <span className="sr"> {HUBSPOT_RECORDS[m.record].many.toLowerCase()}</span>;
                    return (
                      <span className="row">
                        {open && (
                          <Button small why={why} onClick={() => setMapping({ was: m })}>
                            Change{which}
                          </Button>
                        )}
                        <Button small why={why} onClick={() => drop(m)}>
                          Stop using{which}
                        </Button>
                      </span>
                    );
                  },
                },
              ]}
            />
          )}
        </Card>
      )}
      {mapping && (
        <MapRecord
          at={at}
          token={me.token}
          was={mapping.was}
          free={free as HubSpotRecord[]}
          goals={goals}
          onClose={() => setMapping(undefined)}
          onSaved={async () => {
            await read();
            setMapping(undefined);
            say('Saved');
          }}
        />
      )}
      {dialog}
    </>
  );
}
