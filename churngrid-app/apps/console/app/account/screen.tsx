'use client';
import {
  Badge,
  Button,
  Card,
  CodeBoxes,
  Dialog,
  Field,
  Head,
  Message,
  Segmented,
  Table,
  TextField,
  type Theme,
  useTheme,
  useToast,
} from '@churngrid/ui';
import { Mobile } from '@churngrid/ui/icons';
import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgain } from '../../lib/again.tsx';
import { ask, type Refused, useForm } from '../../lib/ask.ts';
import { Emails } from '../../lib/bell.tsx';
import { Frame, Moment } from '../../lib/frame.tsx';
import { type Me, useMe } from '../../lib/me.ts';
import { makePasskey } from '../../lib/passkey.ts';
import { type NewKey, RecoveryCodes, ScanThis, SHOWN_ONCE, useCode } from '../../lib/second-step.tsx';
import { ago, day } from '../../lib/time.ts';

interface Account {
  /** Whether this came through company sign-on. Then the parts that are the person's own stay closed. */
  through: boolean;
  authenticatorSince: string | null;
  recoveryCodesLeft: number;
  passkeys: { id: string; name: string; addedAt: string; usedAt: string | null }[];
  devices: { id: string; device: string; trustedAt: string; usedAt: string }[];
  sessions: Session[];
}
interface Session {
  id: string;
  device: string;
  address: string | null;
  startedAt: string;
  seenAt: string;
  here: boolean;
  company: boolean;
}
/** What the dialog shows: a key for the new phone, and then the codes that come with it. */
type Step = { key: NewKey } | { codes: string[] };

export function Screen() {
  const { me, fault, reload } = useMe('inside');
  const say = useToast();
  const [account, setAccount] = useState<Account>();
  const [problem, setProblem] = useState('');
  const [step, setStep] = useState<Step>();
  const { guard, dialog } = useAgain(me, Boolean(account?.passkeys.length));
  const read = useCallback(() => ask<Account>('/account').then(setAccount, (e: Refused) => setProblem(e.message)), []);
  useEffect(() => {
    if (me) read();
  }, [me, read]);
  /** One change: asks for a code when it has to, then says how it went and reads the page again. */
  const change = async (path: string, body: object, done: string) => {
    try {
      if (!(await guard(() => ask(path, body, me?.token)))) return;
      say(done);
      await read();
    } catch (e) {
      say((e as Refused).message, 'bad');
    }
  };
  const open = async (work: () => Promise<Step>) => {
    try {
      const next = await guard(work);
      if (next) setStep(next);
      await read();
    } catch (e) {
      say((e as Refused).message, 'bad');
    }
  };
  const left = account?.recoveryCodesLeft ?? 0;
  const others = account?.sessions.filter((s) => !s.here).length ?? 0;
  return (
    <Frame me={me} fault={fault || problem} link={['Workspaces', '/workspaces']}>
      <Head title="Your account">
        {me
          ? `${me.name}, ${me.email}. This is how you sign in, which emails you get and how ChurnGrid looks.`
          : 'One moment.'}
      </Head>
      {!account && !fault && !problem && <Moment />}
      {me && account && (
        <>
          {account.through ? (
            <Message tone="info">
              You came in through company sign-on. Your second step and your passkeys can only be changed after signing
              in with a password.
            </Message>
          ) : (
            <div className="cols">
              <Card
                title="Second step"
                about={
                  account.authenticatorSince &&
                  `On since ${day(account.authenticatorSince)}. It cannot be switched off.`
                }
              >
                <div className="stack">
                  <div className="row">
                    <Button
                      icon={Mobile}
                      onClick={() =>
                        open(async () => ({ key: await ask<NewKey>('/auth/second-step/begin', {}, me.token) }))
                      }
                    >
                      Move to a new phone
                    </Button>
                  </div>
                  <div>
                    <h3>Recovery codes</h3>
                    <p className={left < 3 ? 'small' : 'muted small'}>
                      {left} of 8 left. {left < 3 ? 'Make new ones soon.' : 'They are shown only when they are made.'}
                    </p>
                  </div>
                  <div className="row">
                    <Button
                      onClick={() =>
                        open(async () => ({
                          codes: (await ask<{ recoveryCodes: string[] }>('/account/recovery-codes', {}, me.token))
                            .recoveryCodes,
                        }))
                      }
                    >
                      Make new codes
                    </Button>
                  </div>
                </div>
              </Card>
              <Passkeys me={me} account={account} guard={guard} read={read} change={change} />
            </div>
          )}
          <Card
            title="Where you are signed in"
            flush
            footer={
              others > 0 && (
                <Button onClick={() => change('/account/sessions/end', {}, 'Signed out everywhere else')}>
                  Sign out everywhere else
                </Button>
              )
            }
          >
            <Table<Session>
              label="Your sessions"
              rows={account.sessions}
              rowKey={(s) => s.id}
              columns={[
                {
                  title: 'Device',
                  cell: (s) => (
                    <span className="row">
                      <strong>{s.device}</strong>
                      {s.here && <Badge tone="ok">This one</Badge>}
                      {s.company && <Badge>Company sign-on</Badge>}
                    </span>
                  ),
                },
                { title: 'Signed in', cell: (s) => ago(s.startedAt) },
                { title: 'Last used', cell: (s) => ago(s.seenAt) },
                { title: 'Address', cell: (s) => s.address ?? 'Not known' },
                {
                  title: 'Change',
                  actions: true,
                  cell: (s) =>
                    s.here ? (
                      <span className="muted small">Sign out at the top of this page</span>
                    ) : (
                      <Button small onClick={() => change('/account/sessions/end', { id: s.id }, 'Signed out there')}>
                        Sign out<span className="sr"> of {s.device}</span>
                      </Button>
                    ),
                },
              ]}
            />
          </Card>
          {!account.through && (
            <Card title="Trusted devices" about="These sign in with your password alone, until the trust runs out.">
              {account.devices.length === 0 && <p className="muted">None. You can trust one as you give a code.</p>}
              <ul className="list plain">
                {account.devices.map((d) => (
                  <li key={d.id}>
                    <span className="grow">
                      <strong>{d.device}</strong>
                      <br />
                      <span className="muted small">
                        Trusted {ago(d.trustedAt)}, used {ago(d.usedAt)}
                      </span>
                    </span>
                    <Button
                      small
                      onClick={() =>
                        change('/account/devices/remove', { id: d.id }, 'That device is no longer trusted')
                      }
                    >
                      Stop trusting<span className="sr"> {d.device}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Emails me={me} />
          <Card title="Appearance" about="Kept in this browser only.">
            <Appearance />
          </Card>
        </>
      )}
      {dialog}
      {me && (
        <PhoneDialog
          me={me}
          step={step}
          setStep={setStep}
          moved={() => {
            // The move ended every session and began a new one, so this page needs its new token
            reload();
          }}
        />
      )}
    </Frame>
  );
}

function Appearance() {
  const { theme, choose } = useTheme();
  return (
    <Segmented
      label="Colours"
      value={theme}
      onChange={(next) => choose(next as Theme)}
      options={[
        { value: '', label: 'Match my device' },
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
      ]}
    />
  );
}

function PhoneDialog(props: { me: Me; step: Step | undefined; setStep: (s?: Step) => void; moved: () => void }) {
  const { me, step, setStep } = props;
  const { form, busy, faults, message, send } = useCode();
  const close = () => setStep(undefined);
  const codes = step && 'codes' in step ? step.codes : undefined;
  return (
    <Dialog
      open={Boolean(step)}
      // What is shown once goes only when somebody says that they have it
      onClose={codes || busy ? undefined : close}
      title={codes ? 'Save your recovery codes' : 'Set up your new phone'}
      about={
        codes ? SHOWN_ONCE : 'The old phone keeps working until you confirm. Then every other place is signed out.'
      }
      footer={
        codes ? (
          <Button kind="primary" onClick={close}>
            I have saved them
          </Button>
        ) : (
          <>
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button kind="primary" type="submit" form="new-phone" busy={busy}>
              {busy ? 'Checking' : 'Confirm'}
            </Button>
          </>
        )
      }
    >
      {codes && (
        <div className="stack">
          <RecoveryCodes codes={codes} />
        </div>
      )}
      {step && 'key' in step && (
        <form
          id="new-phone"
          ref={form}
          className="stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            send(async (code) => {
              const done = await ask<{ recoveryCodes: string[] }>('/auth/second-step/confirm', { code }, me.token);
              setStep({ codes: done.recoveryCodes });
              props.moved();
            });
          }}
        >
          {message && <Message tone="bad">{message}</Message>}
          <ScanThis value={step.key} />
          <CodeBoxes name="code" label="Six-digit code from the new phone" error={faults.code} autoFocus />
        </form>
      )}
    </Dialog>
  );
}

function Passkeys(props: {
  me: Me;
  account: Account;
  guard: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  read: () => Promise<void>;
  change: (path: string, body: object, done: string) => Promise<void>;
}) {
  const { me, account } = props;
  const say = useToast();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const add = () =>
    run(async () => {
      const name = String(new FormData(form.current ?? undefined).get('name') ?? '');
      const options = await props.guard(() =>
        ask<PublicKeyCredentialCreationOptionsJSON>('/account/passkeys/begin', { name }, me.token),
      );
      if (!options) return;
      await ask('/account/passkeys', { name, answer: await makePasskey(options) }, me.token);
      form.current?.reset();
      say('Passkey added');
      await props.read();
    });
  return (
    <Card
      title="Passkeys"
      about="Sign in with a fingerprint, face or device PIN. Nothing to type, and nothing to give away on a false page."
    >
      <div className="stack">
        {account.passkeys.length === 0 && <p className="muted">None yet.</p>}
        <ul className="list plain">
          {account.passkeys.map((p) => (
            <li key={p.id}>
              <span className="grow">
                <strong>{p.name}</strong>
                <br />
                <span className="muted small">
                  Added {ago(p.addedAt)}
                  {p.usedAt && `, used ${ago(p.usedAt)}`}
                </span>
              </span>
              <Button small onClick={() => props.change('/account/passkeys/remove', { id: p.id }, 'Passkey removed')}>
                Remove<span className="sr"> {p.name}</span>
              </Button>
            </li>
          ))}
        </ul>
        {message && <Message tone="bad">{message}</Message>}
        <form
          ref={form}
          className="stack sm"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Field label="Name for a new passkey" error={faults.name}>
            <TextField name="name" placeholder="Work laptop" maxLength={60} />
          </Field>
          <div className="row">
            <Button type="submit" busy={busy}>
              Add a passkey
            </Button>
          </div>
        </form>
      </div>
    </Card>
  );
}
