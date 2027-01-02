'use client';
import { ROLE_NAMES, type Role } from '@churngrid/contract';
import { Button, Dialog, Field, Message, TextField } from '@churngrid/ui';
import { useRouter } from 'next/navigation';
import { useRef } from 'react';
import { ask, useForm, valuesOf } from './ask.ts';
import { useLive } from './live.ts';
import type { Me } from './me.ts';

export interface Workspace {
  id: string;
  name: string;
  about: string;
  /** When it will be gone, if somebody asked for it to be deleted. It is closed until then. */
  gone: string | null;
}
export interface Organisation {
  id: string;
  name: string;
  role: Role;
  /** The provider to come through before it opens. */
  company: string | null;
  /** Whether it looks after the installation. Others that share it are its customers. */
  runs: boolean;
  /** Whether ChurnGrid went back to a backup and still compares it. Nothing opens until then, and no workspace is named. */
  held: boolean;
  /** Whether a restore has brought something back that an Owner has to decide about. */
  back: boolean;
  /** As with a workspace, for all of it. */
  gone: string | null;
  workspaces: Workspace[];
}
/** "an Owner", "a Viewer". */
export const aRole = (role: Role) => `${/^[AO]/.test(ROLE_NAMES[role]) ? 'an' : 'a'} ${ROLE_NAMES[role]}`;

/** Nothing of it opens until a restore was compared. One that asks for company sign-on first says so instead. */
export const waits = (o: Organisation) => o.held && !o.company;

/** The organisations of the person who is signed in. Gone ones disappear at the next read. Held ones open by themselves. */
export function useOrganisations(me: Me | undefined) {
  const { page, problem, read } = useLive<{ organisations: Organisation[] }>(me ? '/organisations' : '', (p) =>
    p?.organisations.some(waits) ? 10_000 : 0,
  );
  return { organisations: page?.organisations, problem, read };
}

/** Makes a workspace and goes there. */
export function NewWorkspace(props: { me: Me; organisation: Organisation | undefined; onClose: () => void }) {
  const { me, organisation } = props;
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const close = () => {
    clear();
    props.onClose();
  };
  return (
    <Dialog
      open={Boolean(organisation)}
      onClose={close}
      title="New workspace"
      about={`In ${organisation?.name}. It starts empty, and everyone in the organisation can open it.`}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="primary" type="submit" form="new-workspace" busy={busy}>
            {busy ? 'Creating' : 'Create'}
          </Button>
        </>
      }
    >
      <form
        id="new-workspace"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const to = `/organisations/${organisation?.id}/workspaces`;
            const { id } = await ask<{ id: string }>(to, valuesOf(form.current), me.token);
            props.onClose();
            router.push(`/w/${id}/setup`);
          });
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <Field label="Name" error={faults.name}>
          <TextField name="name" placeholder="UK and Ireland" maxLength={120} data-first />
        </Field>
        <Field label="What it covers" hint="Optional. Helps people pick the right one." error={faults.about}>
          <TextField name="about" placeholder="Support contracts" maxLength={200} />
        </Field>
      </form>
    </Dialog>
  );
}
