'use client';
import type { Role } from '@churngrid/contract';
import { Button, Field, Message, TextField } from '@churngrid/ui';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ask, type Refused, useForm, valuesOf } from '../../../lib/ask.ts';
import { toProvider } from '../../../lib/company.ts';
import { Moment } from '../../../lib/frame.tsx';
import { useLink } from '../../../lib/link.ts';
import { aRole } from '../../../lib/organisations.tsx';

interface Invitation {
  email: string;
  name: string;
  role: Role;
  organisation: string;
  hasAccount: boolean;
  /** The provider that everybody has to come through, if there is one. */
  company: string | null;
}
export function Screen() {
  const link = useLink();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const [invitation, setInvitation] = useState<Invitation>();
  const [problem, setProblem] = useState('');
  const [joined, setJoined] = useState(false);
  useEffect(() => {
    if (link === undefined) return;
    if (!link) return setProblem('This page only works from the link in our email.');
    ask<Invitation>('/auth/invitation', { link }).then(setInvitation, (e: Refused) => setProblem(e.message));
  }, [link]);
  if (!invitation)
    return (
      <>
        <h1>Join an organisation</h1>
        {problem ? (
          <Message tone="bad" title={problem}>
            Whoever invited you can send it again from their Team page.
          </Message>
        ) : (
          <Moment />
        )}
        <p className="small">
          <Link href="/sign-in">Back to sign in</Link>
        </p>
      </>
    );
  const { organisation, role, email, hasAccount, company } = invitation;
  if (joined)
    return (
      <>
        <div role="status">
          <h1>You have joined {organisation}</h1>
          <p className="muted">
            {company
              ? `Everyone here signs in through ${company}.`
              : hasAccount
                ? 'It is now in your list of workspaces.'
                : 'Sign in with the password you just chose. You then set up two-step sign-in.'}
          </p>
        </div>
        {(message || faults.email) && <Message tone="bad">{message || faults.email}</Message>}
        {company ? (
          <Button kind="primary" busy={busy} onClick={() => run(() => toProvider(email))}>
            Continue to {company}
          </Button>
        ) : (
          <Link className="btn primary" href={hasAccount ? '/workspaces' : '/sign-in'}>
            {hasAccount ? 'See your workspaces' : 'Sign in'}
          </Link>
        )}
      </>
    );
  return (
    <>
      <div>
        <h1>Join {organisation}</h1>
        <p className="muted wrap">
          You are invited as {aRole(role)}
          {hasAccount && `, with the address ${email}`}.
        </p>
      </div>
      {message && <Message tone="bad">{message}</Message>}
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await ask('/auth/invitation/accept', { ...valuesOf(form.current), link });
            setJoined(true);
          });
        }}
      >
        {!hasAccount && (
          <>
            <Field label="Your name" error={faults.name}>
              <TextField name="name" defaultValue={invitation.name} autoComplete="name" maxLength={120} />
            </Field>
            <Field label="Work email" hint="The invitation only works for this address.">
              <TextField type="email" value={email} autoComplete="username" readOnly />
            </Field>
            {company ? (
              <p className="muted">
                You need no password. {organisation} signs people in through {company}.
              </p>
            ) : (
              <Field
                label="Choose a password"
                hint="At least 12 characters. A few unrelated words work well."
                error={faults.password}
              >
                <TextField name="password" type="password" autoComplete="new-password" />
              </Field>
            )}
          </>
        )}
        <Button kind="primary" type="submit" busy={busy}>
          {busy ? 'Joining' : `Join ${organisation}`}
        </Button>
      </form>
      <p className="small muted">Not expecting this? Close the page and nothing happens.</p>
    </>
  );
}
