'use client';
import { Button, Message } from '@churngrid/ui';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { ask, useForm } from '../../../lib/ask.ts';
import { useLink } from '../../../lib/link.ts';

/** Needs a press, because some mail programs open every link to look at it and would use it up. */
export function Screen() {
  const link = useLink();
  const form = useRef<HTMLFormElement>(null);
  const { busy, message, run } = useForm(form);
  const [email, setEmail] = useState('');
  if (email)
    return (
      <>
        <div role="status">
          <h1>Your account is ready</h1>
          <p className="muted">{email} is confirmed. Sign in and set up your second step.</p>
        </div>
        <Link className="btn primary" href="/sign-in">
          Sign in
        </Link>
      </>
    );
  return (
    <>
      <div>
        <h1>Confirm your email</h1>
        <p className="muted">This makes your account and your organisation.</p>
      </div>
      {link === '' && (
        <Message tone="bad">This page only works from the link in our email. Ask for a new one below.</Message>
      )}
      {message && <Message tone="bad">{message}</Message>}
      <form
        ref={form}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => setEmail((await ask<{ email: string }>('/auth/confirm', { link: link ?? '' })).email));
        }}
      >
        <Button kind="primary" type="submit" busy={busy} disabled={!link}>
          {busy ? 'Confirming' : 'Confirm my email'}
        </Button>
      </form>
      <div className="row apart small">
        <Link href="/sign-up">Ask for a new link</Link>
        <Link href="/sign-in">Sign in</Link>
      </div>
    </>
  );
}
