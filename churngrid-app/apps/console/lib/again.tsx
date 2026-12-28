'use client';
import { SIGN_ON_FAULTS, type SignOnFault } from '@churngrid/contract';
import { Button, CodeBoxes, Dialog, Field, LinkButton, Message, TextField } from '@churngrid/ui';
import { Company, Fingerprint } from '@churngrid/ui/icons';
import { useState } from 'react';
import { ask, Refused } from './ask.ts';
import { throughProvider } from './company.ts';
import type { Me } from './me.ts';
import { withPasskey } from './passkey.ts';
import { useCode } from './second-step.tsx';

/**
 * Risky changes ask for a code or a passkey if none was given in the last 10 minutes (FR-18). The API decides when.
 * `guard` runs the change, asks if it is told to, and runs it again. It gives undefined if the person thinks better of it.
 */
export function useAgain(me: Me | undefined, hasPasskey = me?.hasPasskey ?? false) {
  const [answer, setAnswer] = useState<{ give: (confirmed: boolean) => void }>();
  const guard = async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof Refused && error.problem.type?.endsWith('/confirm-it-is-you'))) throw error;
      const confirmed = await new Promise<boolean>((give) => setAnswer({ give }));
      setAnswer(undefined);
      return confirmed ? work() : undefined;
    }
  };
  const dialog = (
    <Dialog
      open={Boolean(answer)}
      onClose={() => answer?.give(false)}
      title="Confirm that it is you"
      about={`${me?.through ? 'Sign in once more with your company.' : 'This change needs a new code.'} You will not be asked again for 10 minutes.`}
    >
      {answer && me?.through && <ThroughProvider me={me} done={() => answer.give(true)} />}
      {answer && me && !me.through && <Confirm me={me} hasPasskey={hasPasskey} done={() => answer.give(true)} />}
    </Dialog>
  );
  return { guard, dialog };
}

/** Somebody who came through company sign-on has shown nothing here, so the provider asks them once more. */
function ThroughProvider({ me, done }: { me: Me; done: () => void }) {
  const [waiting, setWaiting] = useState<AbortController>();
  const [problem, setProblem] = useState('');
  const go = async () => {
    const mine = new AbortController();
    setWaiting(mine);
    setProblem('');
    try {
      const outcome = await throughProvider('again', '/auth/again/company/begin', me.token, mine.signal);
      if (outcome === 'ok') return done();
      if (outcome !== 'stopped') setProblem(SIGN_ON_FAULTS[outcome as SignOnFault] ?? outcome);
    } catch (e) {
      setProblem((e as Refused).message);
    }
    setWaiting(undefined);
  };
  return (
    <div className="stack">
      {problem && <Message tone="bad">{problem}</Message>}
      <div className="row">
        <Button kind="primary" icon={Company} busy={Boolean(waiting)} onClick={go} data-first>
          {waiting ? 'Waiting for the other window' : 'Company sign-on'}
        </Button>
        {waiting && <LinkButton onClick={() => waiting.abort()}>Stop waiting</LinkButton>}
      </div>
    </div>
  );
}

function Confirm({ me, hasPasskey, done }: { me: Me; hasPasskey: boolean; done: () => void }) {
  const [recovery, setRecovery] = useState(false);
  const { form, busy, faults, message, run, send } = useCode();
  const give = async (given: object) => {
    await ask('/auth/again', given, me.token);
    done();
  };
  return (
    <form
      ref={form}
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!recovery) return send((code) => give({ code }));
        const typed = String(new FormData(e.currentTarget).get('recovery') ?? '');
        run(() => give({ recovery: typed }));
      }}
    >
      {message && <Message tone="bad">{message}</Message>}
      {recovery ? (
        <Field label="Recovery code" error={faults.recovery}>
          <TextField name="recovery" className="mono" autoCapitalize="none" spellCheck={false} />
        </Field>
      ) : (
        <CodeBoxes name="code" error={faults.code} autoFocus />
      )}
      <div className="row">
        <Button kind="primary" type="submit" busy={busy}>
          {busy ? 'Checking' : 'Confirm'}
        </Button>
        {hasPasskey && (
          <Button
            icon={Fingerprint}
            disabled={busy}
            onClick={() =>
              run(async () => {
                await withPasskey('/auth/again/passkey', me.token);
                done();
              })
            }
          >
            Use a passkey
          </Button>
        )}
      </div>
      <p className="small">
        <LinkButton onClick={() => setRecovery(!recovery)}>
          {recovery ? 'Use the app code' : 'Use a recovery code'}
        </LinkButton>
      </p>
    </form>
  );
}
