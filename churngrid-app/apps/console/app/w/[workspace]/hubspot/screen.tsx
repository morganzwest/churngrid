'use client';
import {
  can,
  HUBSPOT_ANSWERS,
  HUBSPOT_KINDS,
  HUBSPOT_RECORDS,
  HUBSPOT_SCOPES,
  type HubSpotRecord,
  type HubSpotScore,
  whoCan,
} from '@churngrid/contract';
import { Badge, Button, Card, Empty, Head, Menu, Message, Table, Toggle, useToast } from '@churngrid/ui';
import { Ellipsis, Flow, Link as LinkIcon, Plus, X } from '@churngrid/ui/icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, type Refused } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { type HubSpotMap, type HubSpotQuestion, MapRecord } from '../../../../lib/hubspot-map.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useQuestion } from '../../../../lib/question.tsx';
import { ago, day, moment } from '../../../../lib/time.ts';

/** One record that a workflow sent. */
interface Evaluation {
  at: string;
  record: HubSpotRecord | null;
  object: string;
  id: string | null;
  goal: string | null;
  answer: HubSpotScore | null;
  problem: string | null;
  /** What the answer did not reach. */
  missed: 'answer' | 'save' | null;
}
interface Page {
  app: boolean;
  connection: {
    account: string;
    portal: number;
    person: string;
    at: string;
    state: 'working' | 'waiting' | 'ended';
    save: boolean;
  } | null;
  maps: HubSpotMap[];
  goals: HubSpotQuestion[];
  recent: Evaluation[];
}
const MISSED = {
  answer: 'This answer did not reach the workflow.',
  save: 'This answer was not saved on the record.',
};
const RISK = { high: { tone: 'bad' }, medium: { tone: 'warn' }, low: {} } as const;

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
  /** Counts what was asked for, because an older answer may come after a newer one. */
  const newest = useRef(0);
  const read = useCallback(() => {
    const mine = ++newest.current;
    return ask<Page>(at).then(
      (found) => {
        if (mine !== newest.current) return;
        setPage(found);
        setProblem('');
      },
      (e: Refused) => setProblem(e.message),
    );
  }, [at]);
  useEffect(() => {
    read();
  }, [read]);
  const undone = page?.recent.some((e) => !e.answer && !e.problem);
  useEffect(() => {
    // Somebody who sent a record in HubSpot comes back to see what came of it
    window.addEventListener('focus', read);
    const timer = undone ? setInterval(read, 3000) : undefined;
    return () => {
      window.removeEventListener('focus', read);
      clearInterval(timer);
    };
  }, [read, undone]);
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
        : 'ChurnGrid deletes its tokens at once and removes its app from your HubSpot account. HubSpot emails the administrators there. Workflows that use the action carry on without an answer. Sources that read from HubSpot keep their copies, and get no new ones until you connect the same account again. Your record types stay here, in case you connect again.',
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
      about: `${HUBSPOT_RECORDS[record].many} no longer answer a question here. Workflows that send them carry on without an answer. Nothing changes in HubSpot.`,
      yes: 'Stop using',
      work: async () => {
        await ask(`${at}/maps/remove`, { record }, me.token);
        say(`${HUBSPOT_RECORDS[record].many} no longer answer a question`);
        await read();
      },
    });

  const save = async (on: boolean) => {
    newest.current++;
    setPage((now) => now && { ...now, connection: now.connection && { ...now.connection, save: on } });
    try {
      await ask(`${at}/save`, { save: on }, me.token);
      say(
        on ? 'Answers are saved on the records from now on' : 'Answers are no longer saved. Those already there stay.',
      );
    } catch (e) {
      say((e as Refused).message, 'bad');
    }
    await read();
  };

  const { connection, maps = [], goals = [], recent = [] } = page ?? {};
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
      <p className="sr" role="status">
        {recent.length > 0 && !undone && 'No record is waiting for an answer.'}
      </p>
      {stays && !connection && (
        <Message tone="warn" title="Remove the app in HubSpot too.">
          ChurnGrid could not remove its app there, so it may still be listed. ChurnGrid can no longer use it. In
          HubSpot, go to the settings, then “Connected apps”, and uninstall ChurnGrid. Do it now, because this message
          is not shown again.
        </Message>
      )}
      {connection?.state === 'ended' && (
        <Message tone="warn" title={`The connection to ${connection.account} has ended.`} actions={go}>
          HubSpot no longer accepts it. The app may have been removed there. ChurnGrid has deleted its tokens. Your
          record types stay here, and sources that read from HubSpot keep their copies.
        </Message>
      )}
      {open && !page?.app && (
        <Message tone="warn" title="This installation no longer has its HubSpot app.">
          Tell whoever runs ChurnGrid for you. The connection ends unless its settings are put back.
        </Message>
      )}
      {page?.app && connection?.state === 'waiting' && (
        <Message tone="warn" title="ChurnGrid cannot renew its access to HubSpot.">
          It tries again every few minutes. If this is still here in an hour, tell whoever runs ChurnGrid for you.
        </Message>
      )}
      {page && !page.app && !connection && (
        <Card>
          <Empty icon={Flow} title="HubSpot is not set up here">
            Whoever runs ChurnGrid for you has to make its app at HubSpot first. The folder <code>hubspot-app</code> in
            the code says how.
          </Empty>
        </Card>
      )}
      {page?.app && !connection && (
        <Card title="Connect your HubSpot account" about="ChurnGrid is a HubSpot app, so nobody copies keys around.">
          <div className="stack sm">
            <p>
              You approve the app in HubSpot, and it asks only for the permissions listed below. Then you come back
              here, and say which record type answers which question. Your workflows then have a new action, “Send
              record for evaluation”. Whoever may add sources can also copy companies, contacts, deals and tickets,
              under Sources.
            </p>
            <div className="row">{go}</div>
          </div>
          <details className="more">
            <summary>Permissions it asks for</summary>
            <p className="muted small">ChurnGrid writes only its own properties, and only once you turn that on.</p>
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
          about="The type of a HubSpot record finds the question, and its ID finds the record."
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
      {open && maps.length > 0 && (
        <Card
          title="The workflow action"
          about="In HubSpot, make a workflow about a record type listed above, add “Send record for evaluation” and choose the question. Later steps can use the answers. If there is none, the workflow carries on and the risk is empty, so give that case a branch of its own."
          flush
        >
          {!maps.some((m) => goals.find((g) => g.id === m.goal)?.live) && (
            <div className="inset">
              <Message tone="warn" title="No question here has a live version.">
                The action gives no answer until one is put live, under Versions.
              </Message>
            </div>
          )}
          <Table
            label="The action’s answers"
            dense
            rows={Object.entries(HUBSPOT_ANSWERS)}
            rowKey={([name]) => name}
            columns={[
              { title: 'Answer', cell: ([, { label }]) => label },
              { title: 'Internal name', cell: ([name]) => <code>{name}</code>, wide: true },
            ]}
          />
          <div className="stack sm inset">
            <Toggle checked={connection.save} why={why} onChange={save}>
              Also save the answers on the record
            </Toggle>
            <p className="muted small">
              ChurnGrid makes its own properties for this, in a group called “ChurnGrid”, and never writes to any other.
              Lists and reports in HubSpot can use them. If there is no answer, the last one saved stays.
            </p>
            <p className="muted small">To find a score here, search the audit trail for its score ID.</p>
          </div>
        </Card>
      )}
      {(recent.length > 0 || (open && maps.length > 0)) && (
        <Card title="Recent evaluations" about="The last ten records that a workflow sent. Kept for four days." flush>
          {recent.length === 0 ? (
            <Empty icon={Flow} title="None yet">
              Turn on a workflow with the action in HubSpot. Each record that it sends is listed here.
            </Empty>
          ) : (
            <Table<Evaluation>
              label="Records that a workflow sent"
              rows={recent}
              rowKey={(e) => `${e.at} ${e.object}`}
              columns={[
                {
                  title: 'Record',
                  cell: (e) => (
                    <>
                      <strong>{e.id ?? e.object}</strong>
                      <br />
                      <span className="muted small">
                        {e.record ? HUBSPOT_RECORDS[e.record].one : 'Record'}
                        {e.id && e.id !== e.object && ` ${e.object}`} in HubSpot
                      </span>
                    </>
                  ),
                },
                { title: 'Question', cell: (e) => goals.find((g) => g.id === e.goal)?.name ?? 'Not known here' },
                {
                  title: 'Answer',
                  wide: true,
                  cell: (e) =>
                    e.answer ? (
                      <>
                        <Badge {...RISK[e.answer.band]}>
                          {e.answer.band.charAt(0).toUpperCase() + e.answer.band.slice(1)}{' '}
                          {Math.round(e.answer.chance * 100)}%
                        </Badge>
                        {e.missed && <p className="muted small">{MISSED[e.missed]}</p>}
                      </>
                    ) : e.problem ? (
                      <>
                        <Badge tone="warn">No answer</Badge>
                        <p className="muted small">{e.problem}</p>
                      </>
                    ) : (
                      'Being worked out'
                    ),
                },
                { title: 'Version', cell: (e) => e.answer?.version ?? '' },
                { title: 'When', cell: (e) => <span title={moment(e.at)}>{ago(e.at)}</span> },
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
