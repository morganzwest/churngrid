import { can, whoCan } from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  Empty,
  Field,
  KeyValues,
  Message,
  TextArea,
  Toggle,
  useToast,
} from '@churngrid/ui';
import { CircleCheck, History } from '@churngrid/ui/icons';
import { useRef, useState } from 'react';
import { useAt } from './add-file.tsx';
import { useAgain } from './again.tsx';
import { ask, Refused, useForm, valuesOf } from './ask.ts';
import { useHere } from './inside.tsx';
import type { Change, VersionPage } from './models.tsx';
import { Untested } from './scores.tsx';
import { number } from './sources.ts';
import { ago, moment } from './time.ts';

type Asking = 'live' | 'approve' | 'refuse';
export const sameTest = (a: VersionPage['result']['split'], b: VersionPage['result']['split']) =>
  a.from === b.from && a.to === b.to && a.test === b.test;

/** What can be done with a version now: put it live, go back to it, or answer a request (FR-103 to FR-106). */
export function LiveButtons(props: {
  page: VersionPage;
  read: () => Promise<unknown>;
  /** Says which version, where there is more than one on the page. */
  named?: boolean;
}) {
  const { page, read, named } = props;
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const [asking, setAsking] = useState<Asking>();
  const [busy, setBusy] = useState(false);
  const { stage, quality, changes } = page;
  const why = can(organisation.role, 'promote') ? undefined : whoCan('promote');
  const waiting = stage === 'waiting' ? changes.find((c) => c.state === 'waiting') : undefined;
  const close = () => setAsking(undefined);
  const withdraw = async () => {
    setBusy(true);
    try {
      await ask(`${at}/versions/withdraw`, { goal: page.goal.id, number: page.number }, me.token);
      say('Request withdrawn');
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    } finally {
      await read();
      setBusy(false);
    }
  };
  return (
    <>
      {waiting?.mine && (
        <Button why={why} busy={busy} onClick={withdraw}>
          Withdraw the request
        </Button>
      )}
      {waiting && !waiting.mine && (
        <>
          <Button why={why} onClick={() => setAsking('refuse')}>
            Refuse
          </Button>
          <Button kind="primary" why={why} onClick={() => setAsking('approve')}>
            Approve
          </Button>
        </>
      )}
      {(stage === 'candidate' || stage === 'retired') && (
        <Button
          kind="primary"
          why={why ?? (quality === 'guessing' ? 'It is no better than guessing' : undefined)}
          onClick={() => setAsking('live')}
        >
          {stage === 'retired'
            ? `Go back to ${named ? `version ${page.number}` : 'this version'}`
            : `Put ${named ? `version ${page.number} ` : ''}live`}
        </Button>
      )}
      {asking && <Decide key={asking} {...{ page, asking, close, read }} />}
    </>
  );
}

function Decide(props: { page: VersionPage; asking: Asking; close: () => void; read: () => Promise<unknown> }) {
  const { page, asking, close, read } = props;
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const ref = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(ref);
  // What the person saw when they decided, although the page behind is read again
  const [{ live, stage, approval }] = useState(page);
  const { question } = page.goal;
  const back = stage === 'retired';
  const tested = page.quality !== 'too_few';
  const left = (tenth: VersionPage['tenth']) =>
    `${number(tenth.found)} of ${number(tenth.rows)} really ${question.past}`;
  const words = {
    live: {
      title: back ? `Go back to version ${page.number}?` : `Put version ${page.number} live?`,
      about: approval
        ? 'This workspace asks for a second person. Your request waits until somebody else approves it.'
        : 'Every new score uses it from now on.',
      button: approval ? 'Ask for approval' : back ? 'Go back' : 'Put live',
    },
    approve: {
      title: `Approve version ${page.number}?`,
      about: 'It goes live at once, and every new score uses it from now on.',
      button: 'Approve',
    },
    refuse: {
      title: `Refuse version ${page.number}?`,
      about: 'What is live now stays as it is.',
      button: 'Refuse',
    },
  }[asking];
  const send = async () => {
    const { reason, untested } = valuesOf(ref.current);
    try {
      await decide(reason, untested !== undefined);
    } finally {
      // Also when it is refused, because then somebody else has changed something
      await read();
    }
  };
  const decide = async (reason: string | undefined, untested: boolean) => {
    const said = await ask<{ live?: boolean }>(
      `${at}/versions/${asking}`,
      {
        goal: page.goal.id,
        number: page.number,
        ...(asking === 'refuse' ? {} : { seen: live?.number ?? null }),
        ...(asking === 'approve' ? {} : { reason }),
        ...(asking === 'live' ? { approval, untested } : {}),
      },
      me.token,
    );
    close();
    say(
      asking === 'refuse'
        ? 'Refused. What is live has not changed.'
        : said.live === false
          ? 'Sent for approval. It is not live yet.'
          : `Version ${page.number} is live`,
    );
  };
  return (
    <Dialog
      open
      onClose={close}
      title={words.title}
      about={words.about}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind={asking === 'refuse' ? 'danger' : 'primary'} type="submit" form="decide" busy={busy}>
            {words.button}
          </Button>
        </>
      }
    >
      <form
        id="decide"
        ref={ref}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          run(send);
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        {asking !== 'refuse' && (
          <>
            <KeyValues
              items={[
                ['Replaces', live ? `Version ${live.number}` : 'Nothing. No version is live yet'],
                ['Riskiest tenth', `${left(page.tenth)}${live ? `. Version ${live.number}: ${left(live.tenth)}` : ''}`],
                ['Old scores', 'Keep the version that made them'],
              ]}
            />
            {live && !sameTest(live.split, page.result.split) && (
              <p className="small muted">
                The two were tested on different rows, so the counts are a guide and not a race.
              </p>
            )}
            {tested && page.low_confidence && <Message tone="warn">This version is marked “Low confidence”.</Message>}
            <Untested by={[{ version: page.number, tested }]} question={question} />
          </>
        )}
        {asking !== 'approve' && (
          <Field label="Why" hint="Kept with the version, for everyone to read." error={faults.reason}>
            <TextArea
              name="reason"
              maxLength={400}
              placeholder={
                asking === 'refuse'
                  ? 'Too few of them were in the test'
                  : back
                    ? 'The newer version gave odd scores for the newest records'
                    : 'Finds more of them in the test'
              }
            />
          </Field>
        )}
        {asking === 'live' && !tested && (
          // Together, so that going to a fault has its words in sight too
          <div className="f">
            <Checkbox name="untested" error={faults.untested}>
              I know that nobody could test this version, and that its scores will say so
            </Checkbox>
          </div>
        )}
      </form>
    </Dialog>
  );
}

/** What became of the last request, for whoever opens the version. */
export function Request({ page }: { page: VersionPage }) {
  const may = can(useHere().organisation.role, 'promote');
  const [last] = page.changes;
  if (last?.state === 'waiting')
    return (
      <Message tone="warn" title={`${last.mine ? 'You' : last.person} asked to put this live ${ago(last.at)}.`}>
        “{last.reason}”{' '}
        {last.mine || !may
          ? 'A different person has to approve it.'
          : 'Look at the results below, then approve or refuse.'}
      </Message>
    );
  if (last?.state === 'refused' && last.decided)
    return (
      <Message tone="info">
        {last.decided.person} refused this {ago(last.decided.at)}: “{last.refusal}”
      </Message>
    );
  return null;
}

const ENDS: Record<Change['state'], string> = {
  live: 'Went live',
  waiting: 'Waiting for approval',
  refused: 'Refused',
  withdrawn: 'Withdrawn',
};
/** Everything that was put live or asked for, newest first, and whether a second person has to approve. */
export function WhatWasLive(props: { changes: Change[]; approval: boolean; read: () => Promise<unknown> }) {
  const { changes, approval, read } = props;
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const [busy, setBusy] = useState(false);
  const { guard, dialog } = useAgain(me);
  const why = can(organisation.role, 'config') ? undefined : whoCan('config');
  const need = async (on: boolean) => {
    setBusy(true);
    try {
      if (!(await guard(() => ask(`${at}/versions/approval`, { on }, me.token)))) return;
      say(on ? 'A second person has to approve each version now' : 'Versions go live without a second person now');
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    } finally {
      await read();
      setBusy(false);
    }
  };
  // The newest one that went live is the one that is live
  const now = changes.find((c) => c.state === 'live');
  return (
    <Card
      title="Going live"
      about="Every time that somebody put a version live or asked for it, with the reason."
      flush
      footer={
        <>
          {why && <span className="muted small">{why}</span>}
          <Toggle checked={approval} disabled={busy} why={why} onChange={need}>
            A second person has to approve each version
          </Toggle>
        </>
      }
    >
      {changes.length > 0 ? (
        <ul className="list wrap">
          {changes.map((c) => (
            <li key={`${c.version} ${c.at}`}>
              <strong className="nowrap">Version {c.version}</strong>
              <div className="grow">
                <span className="wrap">{c.reason}</span>
                <div className="muted small wrap">
                  {c.decided
                    ? `Asked for by ${c.person}, ${moment(c.at)}. ${ENDS[c.state]}, ${c.state === 'refused' ? 'by' : 'approved by'} ${c.decided.person}, ${moment(c.decided.at)}`
                    : `${ENDS[c.state]}. ${c.person}, ${moment(c.ended ?? c.at)}`}
                  {c.refusal && `: “${c.refusal}”`}
                </div>
              </div>
              {c === now && (
                <Badge tone="ok" icon={CircleCheck}>
                  Live now
                </Badge>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Empty icon={History} title="Nothing has been live yet">
          Open a version, look at how good it is, then put it live.
        </Empty>
      )}
      {dialog}
    </Card>
  );
}
