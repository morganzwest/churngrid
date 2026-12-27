'use client';
import { Button, Field, Message, TextField } from '@churngrid/ui';
import { Fingerprint } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef } from 'react';
import { ask, useForm, valuesOf } from '../../../lib/ask.ts';
import { withPasskey } from '../../../lib/passkey.ts';

export function Screen() {
  const form = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const { busy, faults, message, run } = useForm(form);
  return (
    <>
      <div>
        <h1>Sign in</h1>
        <p className="muted">With your work email and password. Your second step comes next.</p>
      </div>
      {message && <Message tone="bad">{message}</Message>}
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const { next } = await ask<{ next: string }>('/auth/sign-in', valuesOf(form.current));
            router.push(next === 'ready' ? '/workspaces' : '/second-step');
          });
        }}
      >
        <Field label="Email" error={faults.email}>
          <TextField name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} />
        </Field>
        <Field label="Password" error={faults.password}>
          <TextField name="password" type="password" autoComplete="current-password" />
        </Field>
        <Button kind="primary" type="submit" busy={busy}>
          {busy ? 'Signing in' : 'Continue'}
        </Button>
      </form>
      <div className="row">
        <Button
          icon={Fingerprint}
          disabled={busy}
          onClick={() =>
            run(async () => {
              await withPasskey('/auth/passkey');
              router.push('/workspaces');
            })
          }
        >
          Use a passkey
        </Button>
      </div>
      <div className="row apart small">
        <Link href="/forgot">Forgotten password</Link>
        <Link href="/sign-up">Create an organisation</Link>
      </div>
    </>
  );
}
