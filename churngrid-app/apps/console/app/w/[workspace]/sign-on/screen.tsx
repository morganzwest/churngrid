'use client';
import {
  can,
  FIRST_ROLES,
  PERMISSIONS,
  ROLE_NAMES,
  type Role,
  SIGN_ON_FAULTS,
  type SignOnFault,
  whoCan,
} from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  CopyText,
  Dialog,
  Dropdown,
  Empty,
  Field,
  Head,
  KeyValues,
  LinkButton,
  Message,
  Segmented,
  TextArea,
  TextField,
  Toggle,
  useToast,
} from '@churngrid/ui';
import { Lock, Plus } from '@churngrid/ui/icons';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgain } from '../../../../lib/again.tsx';
import { ask, type Refused, useForm, valuesOf } from '../../../../lib/ask.ts';
import { throughProvider } from '../../../../lib/company.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { ago, day } from '../../../../lib/time.ts';

type Protocol = 'saml' | 'oidc';
interface Provider {
  protocol: Protocol;
  name: string;
  issuer: string;
  certificates: { ends: string; until: string }[];
  clientId: string | null;
  testedAt: string | null;
  /** Whether it signed the tester in anew, and said when. */
  asksAgain: boolean;
  on: boolean;
  required: boolean;
  keeper: string | null;
}
interface SignOn {
  domains: { name: string; proved: boolean; host: string; record: string }[];
  site: { entity: string; acs: string; redirect: string; start: string };
  provider: Provider | null;
  owners: { id: string; name: string; ready: boolean }[];
  firstRole: Role;
  sessionHours: number;
  trustDays: number;
}
const PROTOCOLS = [
  { value: 'saml', label: 'SAML' },
  { value: 'oidc', label: 'OpenID Connect' },
];
const OWNER_ONLY = 'Only an Owner can change these, because the provider decides who can sign in.';
const NOT_THROUGH =
  'You came in through company sign-on. Only somebody who signs in with a password or a passkey can change this.';

/** Something to confirm before it shuts anybody out. */
interface Question {
  title: string;
  about: string;
  yes: string;
  work: () => void;
}
const NO_PASSWORD = 'Anyone without a password chooses one under Forgotten password.';

export function Screen() {
  const { organisation } = useHere();
  return (
    <>
      <Head title="Sign-on">How people sign in to {organisation.name}. It applies in all its workspaces.</Head>
      {can(organisation.role, 'team') ? (
        <Settings key={organisation.id} />
      ) : (
        <Card>
          <Empty icon={Lock} title="Your role cannot open this">
            {PERMISSIONS.team.allows}. {whoCan('team')}
          </Empty>
        </Card>
      )}
    </>
  );
}

function Settings() {
  const { me, organisation } = useHere();
  const router = useRouter();
  const say = useToast();
  const at = `/organisations/${organisation.id}`;
  const [state, setState] = useState<SignOn>();
  const [problem, setProblem] = useState('');
  const [shown, setShown] = useState<Protocol>();
  const [editing, setEditing] = useState(false);
  const [requiring, setRequiring] = useState(false);
  const [question, setQuestion] = useState<Question>();
  /** The domain whose text record is being looked for, and what was wrong with one. */
  const [looking, setLooking] = useState('');
  const [missing, setMissing] = useState<{ name: string; why: string }>();
  const [testing, setTesting] = useState<AbortController>();
  const [failed, setFailed] = useState('');
  const { guard, dialog } = useAgain(me);
  const read = useCallback(
    () =>
      ask<SignOn>(`${at}/sign-on`).then(
        (found) => {
          setState(found);
          setProblem('');
        },
        (e: Refused) => setProblem(e.message),
      ),
    [at],
  );
  useEffect(() => {
    read();
  }, [read]);
  /** One change: asks for a code when it has to, then says how it went and reads the page again. */
  const change = async (
    path: string,
    body: object,
    done: string,
    wrong: (why: string) => void = (why) => say(why, 'bad'),
  ) => {
    try {
      if (!(await guard(() => ask(`${at}${path}`, body, me.token)))) return false;
      say(done);
      return true;
    } catch (e) {
      wrong((e as Refused).problem.errors?.[0]?.message ?? (e as Refused).message);
      return false;
    } finally {
      await read();
    }
  };
  if (!state) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;

  const { domains, provider, owners, site } = state;
  const protocol = shown ?? provider?.protocol ?? 'saml';
  const proved = domains.some((d) => d.proved);
  const keeper = owners.find((o) => o.id === provider?.keeper);
  const decide = (next: { on?: boolean; required?: boolean; keeper?: string; firstRole?: string }, done: string) =>
    change('/sign-on/switch', next, done);
  const look = async (name: string) => {
    setLooking(name);
    setMissing(undefined);
    await change('/sign-on/domains/check', { name }, `${name} is proved`, (why) => setMissing({ name, why }));
    setLooking('');
  };
  const drop = (d: SignOn['domains'][number]) => {
    const work = () => change('/sign-on/domains/remove', { name: d.name }, `${d.name} removed`);
    if (!d.proved || !provider?.on) return work();
    const last = domains.filter((other) => other.proved).length === 1;
    setQuestion({
      title: `Remove ${d.name}?`,
      about: `Its people can no longer use company sign-on. Everyone who came in that way is signed out. ${NO_PASSWORD}${
        last ? ' It is the last proved domain, so company sign-on goes off.' : ''
      }`,
      yes: 'Remove',
      work,
    });
  };
  const allow = (on: boolean) => {
    if (!on)
      return setQuestion({
        title: 'Switch company sign-on off?',
        about: `Everyone who came in that way is signed out, and signs in with a password and a second step instead. ${NO_PASSWORD}`,
        yes: 'Switch it off',
        work: () => decide({ on: false }, 'Company sign-on is off'),
      });
    const first = owners.find((o) => o.ready && o.id === me.id) ?? owners.find((o) => o.ready);
    const keep = provider?.keeper ?? first?.id;
    return decide({ on: true, ...(keep ? { keeper: keep } : {}) }, 'Company sign-on is on');
  };
  const test = async () => {
    const mine = new AbortController();
    setFailed('');
    setTesting(mine);
    try {
      const outcome = await guard(() => throughProvider('test', `${at}/sign-on/test`, me.token, mine.signal));
      if (outcome === 'ok') say('The test passed');
      else if (outcome && outcome !== 'stopped') setFailed(SIGN_ON_FAULTS[outcome as SignOnFault] ?? outcome);
    } catch (e) {
      setFailed((e as Refused).message);
    }
    setTesting(undefined);
    await read();
  };
  /** Whether this very person has to come back through the provider once it is required. */
  const mine =
    !me.through && keeper?.name !== undefined && domains.some((d) => d.proved && me.email.endsWith(`@${d.name}`));
  const keepsOwn = keeper !== undefined && keeper.id === me.id;
  const locked = organisation.role !== 'owner' ? OWNER_ONLY : me.through ? NOT_THROUGH : undefined;
  const untestable = !proved ? 'Prove a domain first.' : !provider ? 'Add your provider’s details first.' : undefined;
  const unrequirable = !provider?.on
    ? 'Switch it on first.'
    : me.through
      ? NOT_THROUGH
      : !keeper
        ? 'First choose the Owner who keeps other access. They need a passkey, or a password and a second step.'
        : undefined;
  // Most providers have a field for it, and show ChurnGrid among a person's apps
  const start = [
    'Sign-on address',
    <CopyText key="s" name="the sign-on address">
      {site.start}
    </CopyText>,
  ] as const;
  const require = async () => {
    setRequiring(false);
    const done = await decide({ required: true }, 'Company sign-on is required now');
    if (done && mine && !keepsOwn) router.push('/workspaces');
  };

  return (
    <>
      {problem && <Message tone="bad">{problem}</Message>}
      <Card
        title="Company sign-on"
        about={provider?.on ? `On, through ${provider.name}.` : 'Off. Four steps switch it on.'}
      >
        <div className="stack lg">
          <section className="stack sm" aria-label="Domains">
            <h3>1. Prove that your email domain is yours</h3>
            <p className="muted small">
              Add a text record (TXT) to your DNS, and leave it there. It stops anyone else claiming your people.
            </p>
            {domains.map((d) => (
              <div key={d.name} className="stack sm">
                <div className="row">
                  <strong className="wrap">{d.name}</strong>
                  <Badge tone={d.proved ? 'ok' : 'warn'}>{d.proved ? 'Proved' : 'Not proved'}</Badge>
                  {!d.proved && (
                    <Button small busy={looking === d.name} onClick={() => look(d.name)}>
                      Check the DNS<span className="sr"> for {d.name}</span>
                    </Button>
                  )}
                  <Button small why={d.proved && me.through ? NOT_THROUGH : undefined} onClick={() => drop(d)}>
                    Remove<span className="sr"> {d.name}</span>
                  </Button>
                </div>
                {missing?.name === d.name && !d.proved && <Message tone="bad">{missing.why}</Message>}
                {!d.proved && (
                  <KeyValues
                    items={[
                      ['Type', 'TXT'],
                      [
                        'Name',
                        <CopyText key="n" name="the name">
                          {d.host}
                        </CopyText>,
                      ],
                      [
                        'Value',
                        <CopyText key="v" name="the value">
                          {d.record}
                        </CopyText>,
                      ],
                    ]}
                  />
                )}
                {!d.proved && (
                  <p className="muted small">
                    If your DNS page adds {d.name} to every name by itself, enter only _churngrid.
                  </p>
                )}
              </div>
            ))}
            <AddDomain
              at={at}
              label={domains.length ? 'Another domain' : 'Your email domain'}
              guard={guard}
              done={async () => {
                say('Added. Now put the record in your DNS');
                await read();
              }}
            />
          </section>

          <section className="stack sm" aria-label="For your provider">
            <h3>2. Give these to your identity provider</h3>
            <p className="muted small">
              That is the service your people already sign in with, such as Microsoft Entra ID, Okta or Google
              Workspace. Use SAML or OpenID Connect, whichever it offers.
            </p>
            <div>
              <Segmented
                label="Protocol"
                options={PROTOCOLS}
                value={protocol}
                onChange={(p) => setShown(p as Protocol)}
              />
            </div>
            <KeyValues
              items={
                protocol === 'saml'
                  ? [
                      [
                        'Entity ID',
                        <CopyText key="e" name="the entity ID">
                          {site.entity}
                        </CopyText>,
                      ],
                      [
                        'Reply address (ACS)',
                        <CopyText key="a" name="the reply address">
                          {site.acs}
                        </CopyText>,
                      ],
                      start,
                      ['Name ID', 'Email address'],
                    ]
                  : [
                      [
                        'Redirect address (URI)',
                        <CopyText key="r" name="the redirect address">
                          {site.redirect}
                        </CopyText>,
                      ],
                      start,
                      ['Flow', 'Authorisation code with PKCE'],
                      [
                        'Permissions (scopes)',
                        <CopyText key="p" name="the permissions">
                          openid email profile
                        </CopyText>,
                      ],
                    ]
              }
            />
          </section>

          <section className="stack sm" aria-label="Your provider">
            <h3>3. Add your provider’s details</h3>
            {provider ? (
              <KeyValues
                items={[
                  ['Provider', provider.name],
                  ['Protocol', provider.protocol === 'saml' ? 'SAML 2.0' : 'OpenID Connect'],
                  [
                    'Issuer',
                    <span key="i" className="wrap">
                      {provider.issuer}
                    </span>,
                  ],
                  ...(provider.protocol === 'saml'
                    ? provider.certificates.map(
                        (c, i) =>
                          [i ? `Certificate ${i + 1}` : 'Certificate', <Certificate key={c.ends} {...c} />] as const,
                      )
                    : ([
                        ['Client ID', provider.clientId],
                        ['Client secret', 'Stored encrypted, never shown'],
                      ] as const)),
                ]}
              />
            ) : (
              <p className="muted small">None yet. Your provider shows them once ChurnGrid is added there.</p>
            )}
            {locked && <p className="muted small">{locked}</p>}
            <div className="row">
              <Button small why={locked} onClick={() => setEditing(true)}>
                {provider ? 'Change the details' : 'Add the details'}
              </Button>
            </div>
          </section>

          <section className="stack sm" aria-label="Test and switch on">
            <h3>4. Test it, then switch it on</h3>
            <div className="row">
              <Button small busy={Boolean(testing)} why={untestable} onClick={test}>
                {testing ? 'Waiting for the other window' : 'Test sign-on'}
              </Button>
              {testing && <LinkButton onClick={() => testing.abort()}>Stop waiting</LinkButton>}
              {!testing && provider?.testedAt && <Badge tone="ok">Test passed {ago(provider.testedAt)}</Badge>}
              {untestable && <span className="muted small">{untestable}</span>}
            </div>
            {!testing && !failed && provider?.testedAt && !provider.asksAgain && (
              <Message tone="warn" title="One thing does not work with this provider.">
                In the test it did not ask for a new sign-in, or did not say when it was. People who come in through it
                cannot make changes that need confirming, such as changing a role. If you require sign-on, only{' '}
                {keeper?.name ?? 'the Owner who keeps other access'} can, and people from other domains.
              </Message>
            )}
            {failed && (
              <Message tone="bad" title="The test did not pass.">
                {failed}
              </Message>
            )}
            <Toggle
              checked={provider?.on ?? false}
              why={
                provider?.on
                  ? me.through
                    ? NOT_THROUGH
                    : undefined
                  : !proved
                    ? 'Prove a domain first.'
                    : provider?.testedAt
                      ? undefined
                      : 'After a test has passed.'
              }
              onChange={allow}
            >
              <strong>Allow company sign-on</strong>
              <br />
              <span className="muted small">
                {provider?.on || provider?.testedAt
                  ? 'People with a proved domain can choose it on the sign-in page. ChurnGrid then asks for no second step, so ask for one at your provider.'
                  : 'After a test has passed.'}
              </span>
            </Toggle>
            <Toggle
              checked={provider?.required ?? false}
              why={unrequirable}
              onChange={(on) =>
                on ? setRequiring(true) : decide({ required: false }, 'Company sign-on is optional again')
              }
            >
              <strong>Require it for everyone with a proved domain</strong>
              <br />
              <span className="muted small">
                {unrequirable ??
                  'One Owner keeps a passkey, or a password and a second step, so a broken provider cannot lock everyone out.'}
              </span>
            </Toggle>
            {provider?.on && (
              <div className="fields pairs">
                <Field
                  label="The Owner who keeps other access"
                  hint="Only Owners with a passkey, or a password and a second step, are listed."
                >
                  <Dropdown
                    value={provider.keeper ?? ''}
                    why={me.through ? NOT_THROUGH : undefined}
                    placeholder="Choose"
                    options={owners
                      .filter((o) => o.ready || o.id === provider.keeper)
                      .map((o) => ({ value: o.id, label: o.name }))}
                    onChange={(id) => decide({ keeper: id }, 'Saved')}
                  />
                </Field>
                <Field label="Role of people who sign on for the first time" hint="Never Admin or Owner.">
                  <Dropdown
                    value={state.firstRole}
                    options={FIRST_ROLES.map((r) => ({ value: r, label: ROLE_NAMES[r] }))}
                    onChange={(firstRole) => decide({ firstRole }, 'Saved')}
                  />
                </Field>
              </div>
            )}
          </section>
        </div>
      </Card>
      <Rules key={`${state.sessionHours} ${state.trustDays}`} state={state} change={change} />
      <ProviderDialog
        open={editing}
        protocol={protocol}
        provider={provider}
        at={at}
        guard={guard}
        onClose={() => setEditing(false)}
        done={async () => {
          setShown(undefined);
          setFailed('');
          say('Saved. Now test it and switch it on');
          await read();
        }}
      />
      <Dialog
        open={requiring}
        onClose={() => setRequiring(false)}
        title="Require company sign-on?"
        about={`Passwords and passkeys stop opening ${organisation.name} at once for everyone with a proved domain, except ${keeper?.name}.`}
        footer={
          <>
            <Button onClick={() => setRequiring(false)}>Cancel</Button>
            <Button kind="primary" onClick={require}>
              Require it
            </Button>
          </>
        }
      >
        <div className="stack sm">
          <p>
            First make sure that everyone who needs ChurnGrid may use it at {provider?.name}. If {provider?.name} fails,{' '}
            {keeper?.name} can still sign in here and switch this off.
          </p>
          {mine && !keepsOwn && <p>This includes you. You carry on after signing in through {provider?.name}.</p>}
        </div>
      </Dialog>
      <Dialog
        open={Boolean(question)}
        onClose={() => setQuestion(undefined)}
        title={question?.title ?? ''}
        about={question?.about}
        footer={
          <>
            <Button onClick={() => setQuestion(undefined)}>Cancel</Button>
            <Button
              kind="danger"
              onClick={() => {
                question?.work();
                setQuestion(undefined);
              }}
            >
              {question?.yes}
            </Button>
          </>
        }
      />
      {dialog}
    </>
  );
}

const A_MONTH = 30 * 24 * 60 * 60_000;
function Certificate({ ends, until }: { ends: string; until: string }) {
  const left = Date.parse(until) - Date.now();
  const over = left < 0;
  return (
    <span className="wrap">
      Fingerprint ends <code>{ends}</code>, {over ? 'ran out on' : 'valid until'} {day(until)}{' '}
      {over ? <Badge tone="warn">Out of date</Badge> : left < A_MONTH && <Badge tone="warn">Runs out soon</Badge>}
    </span>
  );
}

type Guard = <T>(work: () => Promise<T>) => Promise<T | undefined>;

function AddDomain(props: { at: string; label: string; guard: Guard; done: () => Promise<void> }) {
  const { at, label, guard, done } = props;
  const { me } = useHere();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  return (
    <form
      ref={form}
      className="stack sm"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          if (!(await guard(() => ask(`${at}/sign-on/domains`, valuesOf(form.current), me.token)))) return;
          form.current?.reset();
          await done();
        });
      }}
    >
      {message && <Message tone="bad">{message}</Message>}
      <Field label={label} error={faults.name}>
        <TextField name="name" placeholder="harbour.example" autoCapitalize="none" spellCheck={false} />
      </Field>
      <div className="row">
        <Button small type="submit" icon={Plus} busy={busy}>
          Add a domain
        </Button>
      </div>
    </form>
  );
}

function ProviderDialog(props: {
  open: boolean;
  protocol: Protocol;
  provider: Provider | null;
  at: string;
  guard: Guard;
  onClose: () => void;
  done: () => Promise<void>;
}) {
  const { protocol, provider } = props;
  const { me } = useHere();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const saml = protocol === 'saml';
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title="Your provider’s details"
      about={
        provider?.on
          ? `Saving switches company sign-on off and signs out everyone who came in that way. Then test it, switch it on, and require it again if you ${provider.required ? 'still want to' : 'like'}.`
          : saml
            ? 'For SAML. Your provider calls them its metadata.'
            : 'For OpenID Connect. Your provider shows them for each app.'
      }
      footer={
        <>
          <Button onClick={props.onClose}>Cancel</Button>
          <Button kind="primary" type="submit" form="provider" busy={busy}>
            {busy ? 'Checking' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        id="provider"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const body = { protocol, ...valuesOf(form.current) };
          run(async () => {
            if (!(await props.guard(() => ask(`${props.at}/sign-on/provider`, body, me.token)))) return;
            props.onClose();
            await props.done();
          });
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <p className="muted small">
          ChurnGrid knows people by their email address, so your provider must not let them change it themselves.
        </p>
        <Field label="Name that people will see" error={faults.name}>
          <TextField
            name="name"
            defaultValue={provider?.name ?? ''}
            placeholder="Harbour ID"
            maxLength={60}
            data-first
          />
        </Field>
        {saml ? (
          <Field
            label="Metadata address, or the metadata itself"
            hint="It holds the sign-in address and the signing certificate. Nothing in it is secret."
            error={faults.metadata}
          >
            <TextArea
              name="metadata"
              className="mono"
              rows={5}
              maxLength={60_000}
              spellCheck={false}
              placeholder="https://id.harbour.example/metadata"
            />
          </Field>
        ) : (
          <>
            <Field
              label="Issuer"
              hint="The address that holds your organisation’s ID, with or without /.well-known/openid-configuration."
              error={faults.issuer}
            >
              <TextField
                name="issuer"
                defaultValue={provider?.protocol === 'oidc' ? provider.issuer : ''}
                placeholder="https://id.harbour.example"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Field>
            <Field label="Client ID" error={faults.clientId}>
              <TextField
                name="clientId"
                defaultValue={provider?.clientId ?? ''}
                autoCapitalize="none"
                spellCheck={false}
              />
            </Field>
            <Field
              label="Client secret"
              hint="Encrypted before it is stored, and never shown again."
              error={faults.secret}
            >
              <TextField name="secret" type="password" autoComplete="new-password" maxLength={2000} />
            </Field>
          </>
        )}
      </form>
    </Dialog>
  );
}

function Rules(props: { state: SignOn; change: (path: string, body: object, done: string) => Promise<boolean> }) {
  const [hours, setHours] = useState(String(props.state.sessionHours));
  const [days, setDays] = useState(String(props.state.trustDays));
  const [busy, setBusy] = useState(false);
  return (
    <Card
      title="Sign-in rules"
      about="Two-step sign-in is required for everyone who signs in with a password or a passkey. For company sign-on, ask for it at your provider."
    >
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          // Only what was changed here, because somebody else may have changed the other
          const { sessionHours, trustDays } = props.state;
          const next = {
            ...(Number(hours) === sessionHours ? {} : { sessionHours: Number(hours) }),
            ...(Number(days) === trustDays ? {} : { trustDays: Number(days) }),
          };
          await props.change('/sign-in-rules', next, 'Rules saved');
          setBusy(false);
        }}
      >
        <div className="fields pairs">
          <Field label="Sign people out after">
            <Dropdown
              value={hours}
              onChange={setHours}
              options={['4', '8', '12', '24'].map((value) => ({ value, label: `${value} hours` }))}
            />
          </Field>
          <Field label="A trusted device stays trusted for">
            <Dropdown
              value={days}
              onChange={setDays}
              options={[
                { value: '0', label: 'Never trust a device' },
                { value: '7', label: '7 days' },
                { value: '30', label: '30 days' },
              ]}
            />
          </Field>
        </div>
        <div className="row">
          <Button type="submit" busy={busy}>
            Save the rules
          </Button>
        </div>
      </form>
    </Card>
  );
}
