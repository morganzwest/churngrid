'use client';
import { Button, Checkbox, CodeBoxes, Field, LinkButton, Message, TextField, useToast } from '@churngrid/ui';
import { Copy, Download } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ask, Refused, useForm } from '../../../lib/ask.ts';
import { type Me, useMe } from '../../../lib/me.ts';
import { QrCode } from '../../../lib/qr.tsx';

export function Screen() {
  const { me, fault } = useMe('second-step');
  if (fault) return <Message tone="bad">{fault}</Message>;
  if (!me)
    return (
      <p className="muted" role="status">
        One moment.
      </p>
    );
  return <>{me.next === 'set-up' ? <SetUp me={me} /> : <GiveCode me={me} />}</>;
}

/** Takes the focus as a step begins, unless the first box of a code should have it. */
const Title = (props: { children: string; about: ReactNode; focus?: boolean }) => {
  const title = useRef<HTMLHeadingElement>(null);
  const { focus = true } = props;
  useEffect(() => {
    if (focus) title.current?.focus();
  }, [focus]);
  return (
    <div>
      <h1 ref={title} tabIndex={-1}>
        {props.children}
      </h1>
      <p className="muted">{props.about}</p>
    </div>
  );
};

/** The code in the six boxes. They are emptied when it is refused, because the next one is different. */
function useCode() {
  const form = useRef<HTMLFormElement>(null);
  const state = useForm(form);
  const send = (work: (code: string) => Promise<void>) =>
    state.run(async () => {
      const code = new FormData(form.current ?? undefined).getAll('code').join('');
      if (code.length !== 6)
        throw new Refused({
          status: 422,
          detail: '',
          errors: [{ field: 'code', message: 'Enter all six digits.' }],
        });
      try {
        await work(code);
      } catch (error) {
        for (const box of form.current?.querySelectorAll<HTMLInputElement>('[name=code]') ?? []) box.value = '';
        throw error;
      }
    });
  return { form, ...state, send };
}

function SignOut({ me, children }: { me: Me; children: ReactNode }) {
  const router = useRouter();
  return (
    <LinkButton
      onClick={() =>
        ask('/auth/sign-out', {}, me.token)
          .catch(() => undefined)
          .then(() => router.push('/sign-in'))
      }
    >
      {children}
    </LinkButton>
  );
}

function SetUp({ me }: { me: Me }) {
  const { form, busy, faults, message, send } = useCode();
  const [key, setKey] = useState<{ key: string; link: string }>();
  const [fault, setFault] = useState('');
  const [codes, setCodes] = useState<string[]>();
  useEffect(() => {
    ask<{ key: string; link: string }>('/auth/second-step/begin', {}, me.token).then(setKey, (e: Refused) =>
      setFault(e.message),
    );
  }, [me.token]);
  if (codes) return <RecoveryCodes codes={codes} />;
  return (
    <>
      <Title about="Everyone uses a second step. Scan this with an authenticator app, then enter the code it shows.">
        Protect your account
      </Title>
      {(fault || message) && <Message tone="bad">{fault || message}</Message>}
      {key && (
        <div className="row top">
          <QrCode text={key.link} label="QR code for your authenticator app" />
          <div className="grow beside">
            <p className="small">
              <strong>Cannot scan?</strong>
              <br />
              Type this key into the app:
            </p>
            <p className="mono wrap">{key.key.match(/.{4}/g)?.join(' ')}</p>
          </div>
        </div>
      )}
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          send(async (code) => {
            const done = await ask<{ recoveryCodes: string[] }>('/auth/second-step/confirm', { code }, me.token);
            setCodes(done.recoveryCodes);
          });
        }}
      >
        <CodeBoxes name="code" error={faults.code} />
        <Button kind="primary" type="submit" busy={busy} disabled={!key}>
          {busy ? 'Checking' : 'Confirm'}
        </Button>
      </form>
      <p className="small">
        <SignOut me={me}>Sign out</SignOut>
      </p>
    </>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const router = useRouter();
  const say = useToast();
  const copy = () =>
    navigator.clipboard.writeText(codes.join('\n')).then(
      () => say('Copied'),
      () => say('Your browser blocked copying. Select the codes and copy them instead.', 'bad'),
    );
  const save = () => {
    const url = URL.createObjectURL(
      new Blob([`ChurnGrid recovery codes. Each one works once.\n\n${codes.join('\n')}\n`], { type: 'text/plain' }),
    );
    const link = Object.assign(document.createElement('a'), { href: url, download: 'churngrid-recovery-codes.txt' });
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <Title about="Each one signs you in once if you lose your phone. They are shown only now, because ChurnGrid keeps a fingerprint and not the code.">
        Save your recovery codes
      </Title>
      <div className="card">
        <ul className="mono codes" aria-label="Recovery codes">
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
      </div>
      <div className="row">
        <Button icon={Copy} onClick={copy}>
          Copy codes
        </Button>
        <Button icon={Download} onClick={save}>
          Download
        </Button>
      </div>
      <Button kind="primary" onClick={() => router.push('/workspaces')}>
        I have saved them
      </Button>
    </>
  );
}

function GiveCode({ me }: { me: Me }) {
  const router = useRouter();
  const [recovery, setRecovery] = useState(false);
  const app = useCode();
  const trusts = (form: HTMLFormElement | null) => new FormData(form ?? undefined).has('trust');
  const finish = async (given: { code: string } | { recovery: string }) => {
    await ask('/auth/second-step', { ...given, trust: trusts(app.form.current) }, me.token);
    router.push('/workspaces');
  };
  return (
    <>
      <Title
        key={String(recovery)}
        focus={recovery}
        about={
          recovery ? 'Enter one of the codes you saved. Each works once.' : 'From the authenticator app on your phone.'
        }
      >
        {recovery ? 'Use a recovery code' : 'Enter your six-digit code'}
      </Title>
      {app.message && <Message tone="bad">{app.message}</Message>}
      <form
        ref={app.form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!recovery) return app.send((code) => finish({ code }));
          const typed = String(new FormData(e.currentTarget).get('recovery') ?? '');
          app.run(() => finish({ recovery: typed }));
        }}
      >
        {recovery ? (
          <Field label="Recovery code" error={app.faults.recovery}>
            <TextField name="recovery" className="mono" autoCapitalize="none" spellCheck={false} />
          </Field>
        ) : (
          <CodeBoxes name="code" error={app.faults.code} autoFocus />
        )}
        {me.trustDays > 0 ? (
          <Checkbox name="trust">Trust this device for {me.trustDays} days</Checkbox>
        ) : (
          <p className="muted small">Your organisation asks for a code every time, so a device cannot be trusted.</p>
        )}
        <Button kind="primary" type="submit" busy={app.busy}>
          {app.busy ? 'Signing in' : 'Sign in'}
        </Button>
      </form>
      <div className="row apart small">
        <LinkButton onClick={() => setRecovery(!recovery)}>
          {recovery ? 'Use the app code' : 'Use a recovery code'}
        </LinkButton>
        <SignOut me={me}>Back</SignOut>
      </div>
    </>
  );
}
