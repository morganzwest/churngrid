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
  if (sent) return <Sent>If {sent} has an account, a link is on its way. It works once and lasts 30 minutes.</Sent>;
  return (
    <>
      <div>
        <h1>Forgotten password</h1>
        <p className="muted">
          We send a link to choose a new one. The answer is the same whether or not the address has an account.
        </p>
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
            await ask('/auth/forgot', values);
            setSent(values.email ?? '');
          });
        }}
      >
        <Field label="Email" error={faults.email}>
          <TextField name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} />
        </Field>
        <Button kind="primary" type="submit" busy={busy}>
          {busy ? 'Sending' : 'Send the link'}
        </Button>
      </form>
      <p className="small">
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </>
  );
}
