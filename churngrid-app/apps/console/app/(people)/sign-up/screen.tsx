'use client';
import { Button, Field, Message, TextField } from '@churngrid/ui';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { ask, useForm, valuesOf } from '../../../lib/ask.ts';
import { Sent } from '../sent.tsx';

export function Screen() {
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const [sent, setSent] = useState('');
  if (sent)
    return <Sent>We sent a message to {sent}. Open the link in it to finish. It works once and lasts 24 hours.</Sent>;
  return (
    <>
      <div>
        <h1>Create an organisation</h1>
        <p className="muted">You become its Owner and can invite others.</p>
      </div>
      {message && <Message tone="bad">{message}</Message>}
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const values = valuesOf(form.current);
          run(async () => {
            await ask('/auth/sign-up', values);
            setSent(values.email ?? '');
          });
        }}
      >
        <Field label="Organisation" error={faults.organisation}>
          <TextField name="organisation" autoComplete="organization" maxLength={120} />
        </Field>
        <Field label="Your name" error={faults.name}>
          <TextField name="name" autoComplete="name" maxLength={120} />
        </Field>
        <Field label="Work email" error={faults.email}>
          <TextField name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} />
        </Field>
        <Field label="Password" hint="At least 12 characters. A few unrelated words work well." error={faults.password}>
          <TextField name="password" type="password" autoComplete="new-password" />
        </Field>
        <Button kind="primary" type="submit" busy={busy}>
          {busy ? 'Checking' : 'Continue'}
        </Button>
      </form>
      <p className="small">
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </>
  );
}
