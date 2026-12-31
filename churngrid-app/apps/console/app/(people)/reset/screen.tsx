'use client';
import { Button, Field, Message, TextField } from '@churngrid/ui';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { ask, useForm, valuesOf } from '../../../lib/ask.ts';
import { useLink } from '../../../lib/link.ts';

export function Screen() {
  const link = useLink();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const [done, setDone] = useState(false);
  if (done)
    return (
      <>
        <div>
          <h1 tabIndex={-1}>Your password is changed</h1>
          <p className="muted">You were signed out everywhere, in case somebody else knew the old one.</p>
        </div>
        <Link className="btn primary" href="/sign-in">
          Sign in
        </Link>
      </>
    );
  return (
    <>
      <h1>Choose a new password</h1>
      {link === '' && (
        <Message tone="bad">This page only works from the link in our email. Ask for a new one below.</Message>
      )}
      {message && <Message tone="bad">{message}</Message>}
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await ask('/auth/reset', { ...valuesOf(form.current), link: link ?? '' });
            setDone(true);
          });
        }}
      >
        <Field
          label="New password"
          hint="At least 12 characters. A few unrelated words work well."
          error={faults.password}
        >
          <TextField name="password" type="password" autoComplete="new-password" />
        </Field>
        <Button kind="primary" type="submit" busy={busy} disabled={!link}>
          {busy ? 'Changing' : 'Change my password'}
        </Button>
      </form>
      <p className="small">
        <Link href="/forgot">Ask for a new link</Link>
      </p>
    </>
  );
}
