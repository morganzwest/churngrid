'use client';
import { NOT_SAID, OPEN_FAULTS, SIGN_ON_FAULTS } from '@churngrid/contract';
import { Button, Dialog, Field, Message, TextField } from '@churngrid/ui';
import { Company, Fingerprint } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ask, useForm, valuesOf } from '../../../lib/ask.ts';
import { toProvider } from '../../../lib/company.ts';
import { withPasskey } from '../../../lib/passkey.ts';

export function Screen() {
  const form = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const { busy, faults, message, run } = useForm(form);
  /** The address typed so far, once somebody asks for company sign-on. */
  const [asking, setAsking] = useState<string>();
  /** Why company sign-on did not work, for somebody who has just come back from it. */
  const [back, setBack] = useState('');
  useEffect(() => {
    const why = new URLSearchParams(location.search).get('sign-on');
    if (!why) return;
    history.replaceState(null, '', location.pathname);
    const known = OPEN_FAULTS.find((f) => f === why);
    if (known) setBack(SIGN_ON_FAULTS[known]);
    else if (why === NOT_SAID)
      setBack(
        'Your provider’s answer was not accepted. Try again. If it happens again, ask an Owner or Admin to look in the audit trail.',
      );
  }, []);
  return (
    <>
      <div>
        <h1>Sign in</h1>
        <p className="muted">With your work email and password. Your second step comes next.</p>
      </div>
      {message ? (
        <Message tone="bad">{message}</Message>
      ) : (
        back && (
          <Message tone="bad" title="Company sign-on did not work.">
            {back}
          </Message>
        )
      )}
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
        <Button icon={Company} disabled={busy} onClick={() => setAsking(valuesOf(form.current).email ?? '')}>
          Company sign-on
        </Button>
      </div>
      <div className="row apart small">
        <Link href="/forgot">Forgotten password</Link>
        <Link href="/sign-up">Create an organisation</Link>
      </div>
      <CompanySignOn email={asking} onClose={() => setAsking(undefined)} />
    </>
  );
}

function CompanySignOn(props: { email: string | undefined; onClose: () => void }) {
  const { email } = props;
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const close = () => {
    clear();
    props.onClose();
  };
  return (
    <Dialog
      open={email !== undefined}
      onClose={close}
      title="Company sign-on"
      about="Your work email shows which identity provider to go to. It signs you in, and brings you back here."
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="primary" type="submit" form="company" busy={busy}>
            {busy ? 'Going there' : 'Continue'}
          </Button>
        </>
      }
    >
      <form
        id="company"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(() => toProvider(valuesOf(form.current).email ?? ''));
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <Field label="Work email" error={faults.email}>
          <TextField
            name="email"
            type="email"
            defaultValue={email ?? ''}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            data-first
          />
        </Field>
      </form>
    </Dialog>
  );
}
