'use client';
import { can, whoCan } from '@churngrid/contract';
import { Button, Card, Dialog, Field, Message, TextField, useToast } from '@churngrid/ui';
import { Trash } from '@churngrid/ui/icons';
import { useRef, useState } from 'react';
import { useAgain } from './again.tsx';
import { ask, type Refused, useForm, valuesOf } from './ask.ts';
import type { Me } from './me.ts';
import type { Organisation, Workspace } from './organisations.tsx';
import { day } from './time.ts';

/** One workspace, or the whole organisation when none is named (FR-157). */
type Of = { me: Me; organisation: Organisation; workspace?: Workspace; read: () => Promise<unknown> };
const atOf = ({ organisation, workspace }: Of) =>
  `/organisations/${organisation.id}${workspace ? `/workspaces/${workspace.id}` : ''}/delete`;
const wordOf = ({ workspace }: Of) => (workspace ? 'workspace' : 'organisation');

/** Says that it is closed and when it will be gone, and lets an Owner cancel that. Nothing when it is open. */
export function Closed(props: Of) {
  const { me, organisation, workspace, read } = props;
  const say = useToast();
  const [busy, setBusy] = useState(false);
  const { name, gone } = workspace ?? organisation;
  if (!gone) return null;
  const cancel = async () => {
    setBusy(true);
    try {
      await ask(`${atOf(props)}/cancel`, {}, me.token);
      say(`${name} is open again`);
    } catch (e) {
      say((e as Refused).message, 'bad');
    }
    await read();
    setBusy(false);
  };
  return (
    <Message
      tone="warn"
      title={`${name} is closed, and will be deleted on ${day(gone)}.`}
      actions={
        can(organisation.role, 'destroy') && (
          <Button small busy={busy} onClick={cancel}>
            Cancel the deletion
            {!workspace && <span className="sr"> of the organisation</span>}
          </Button>
        )
      }
    >
      {workspace ? 'Nothing runs in it' : 'Nothing runs in any of its workspaces'} until then. You can still look at
      everything and download what you want to keep.
      {!can(organisation.role, 'destroy') && ' An Owner can cancel this.'}
    </Message>
  );
}

/** The place in the settings where deleting begins. */
export function DeleteCard(props: Of) {
  const { me, organisation, workspace } = props;
  const word = wordOf(props);
  const { gone } = workspace ?? organisation;
  const [open, setOpen] = useState(false);
  const why = !can(organisation.role, 'destroy')
    ? whoCan('destroy')
    : gone
      ? `This ${word} is being deleted already.`
      : !workspace && me.through
        ? 'You came in through company sign-on. Only an Owner who signs in with a password or a passkey can do this.'
        : undefined;
  return (
    <Card title={`Delete this ${word}`} about="It closes at once, and is removed for good 30 days later.">
      <div className="stack">
        <p>
          {workspace
            ? 'Everything in it goes: its sources, versions, scores, reports and keys. Other workspaces are not touched.'
            : `Every workspace of ${organisation.name} goes, with the team, the audit trail and the encryption keys.`}{' '}
          An Owner can cancel for as long as the 30 days last.
        </p>
        <div className="row">
          <Button kind="danger" icon={Trash} why={why} onClick={() => setOpen(true)}>
            Delete this {word}
          </Button>
        </div>
      </div>
      <DeleteDialog {...props} open={open} onClose={() => setOpen(false)} />
    </Card>
  );
}

export function DeleteDialog(props: Of & { open: boolean; onClose: () => void }) {
  const { me, organisation, workspace, read } = props;
  const { name } = workspace ?? organisation;
  const word = wordOf(props);
  const say = useToast();
  const { guard, dialog } = useAgain(me);
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const close = () => {
    clear();
    props.onClose();
  };
  const go = () =>
    run(async () => {
      const typed = valuesOf(form.current);
      if (!(await guard(() => ask(atOf(props), typed, me.token)))) return;
      await read();
      props.onClose();
      say(`${name} is closed`);
    });
  return (
    <>
      <Dialog
        open={props.open}
        onClose={close}
        title={`Delete ${name}?`}
        about={`The ${word} closes at once. After 30 days it is removed, and nobody can bring it back.`}
        footer={
          <>
            <Button onClick={close}>Keep it</Button>
            <Button kind="danger" type="submit" form="delete" busy={busy}>
              {busy ? 'Closing' : `Delete this ${word}`}
            </Button>
          </>
        }
      >
        <form
          id="delete"
          ref={form}
          className="stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            go();
          }}
        >
          {message && <Message tone="bad">{message}</Message>}
          <WhatGoes whole={!workspace} />
          <Field
            label={
              <>
                Type <strong>{name}</strong> to confirm
              </>
            }
            error={faults.name}
          >
            <TextField name="name" autoCapitalize="none" autoComplete="off" spellCheck={false} />
          </Field>
        </form>
      </Dialog>
      {dialog}
    </>
  );
}

const WhatGoes = ({ whole }: { whole: boolean }) => (
  <>
    <div>
      <h3>For the next 30 days</h3>
      <ul>
        <li>No copies, scores, digests, reports, webhooks, answers to HubSpot or API calls.</li>
        <li>People can still open it, look at everything and download what they want to keep.</li>
        <li>An Owner can cancel. Everything then goes on as before.</li>
      </ul>
    </div>
    <div>
      <h3>Will be deleted after that</h3>
      <ul>
        {whole && <li>Every workspace, and in each of them:</li>}
        <li>Sources and their copies, questions, versions, scores, actions and reports, with all files.</li>
        <li>
          Passwords and keys of other systems. Approvals that you gave to accounting, Google and HubSpot are handed back
          first.
        </li>
        <li>API keys, webhooks and the audit trail of {whole ? 'each' : 'the'} workspace.</li>
        {whole && (
          <>
            <li>The team, invitations, sign-on, and the audit trail of the organisation.</li>
            <li>The accounts of people who belong to no other organisation here.</li>
            <li>Every encryption key of the organisation.</li>
          </>
        )}
      </ul>
    </div>
    <div>
      <h3>Stays</h3>
      <ul>
        {whole ? (
          <li>Other organisations here, and the accounts of people who belong to one of them.</li>
        ) : (
          <li>
            The organisation, its team and its other workspaces. Its own audit trail keeps who deleted this one, its
            name and when.
          </li>
        )}
        <li>Everything in your own systems, in HubSpot, and in files and emails that people kept.</li>
        <li>
          Backups of ChurnGrid, until they expire, normally after 35 days.{' '}
          {whole
            ? 'Destroying the keys makes the files in them unreadable only once the backup of the database, which has the keys too, has expired as well.'
            : 'The files in them can be read until then, because the organisation keeps its keys.'}
        </li>
      </ul>
    </div>
  </>
);
