'use client';
import { CALL_PROBLEMS, GENUINE, WEBHOOK_EVENTS, type WebhookEvent } from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Code,
  Dialog,
  Empty,
  Field,
  Message,
  Segmented,
  Table,
  TextField,
  useToast,
} from '@churngrid/ui';
import { Plus, Webhook } from '@churngrid/ui/icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgain } from './again.tsx';
import { ask, type Refused, useForm, valuesOf } from './ask.ts';
import { Moment } from './frame.tsx';
import { useHere } from './inside.tsx';
import { useQuestion } from './question.tsx';
import { ago, moment } from './time.ts';

interface Said {
  answer: number | null;
  problem: string | null;
}
interface Call extends Said {
  id: string;
  type: WebhookEvent;
  test: boolean;
  status: 'waiting' | 'sent' | 'failed';
  tries: number;
  at: string;
  triedAt: string | null;
  nextAt: string | null;
}
interface Hook {
  id: string;
  url: string;
  events: WebhookEvent[];
  status: 'active' | 'failing' | 'paused' | 'stopped';
  last: Call | null;
}
interface Sent extends Said {
  headers: Record<string, string>;
  body: string;
  ms: number;
}
/** A test call, from the moment the button is pressed. */
interface Testing {
  hook: Hook;
  sent?: Sent;
  problem?: string;
}
/** In a word or two, and then why if there is more to say. */
const short = ({ answer }: Said) => (answer ? `Answered ${answer}` : 'Failed');
const why = ({ answer, problem }: Said) =>
  answer === null && (CALL_PROBLEMS[problem ?? ''] ?? 'ChurnGrid itself could not send it.');
const good = ({ answer }: Said) => answer !== null && answer >= 200 && answer < 300;
const STATUS = {
  active: ['ok', 'Active'],
  failing: ['warn', 'Failing'],
  paused: ['info', 'Paused'],
  stopped: ['bad', 'Paused by ChurnGrid'],
} as const;
/** Which one, where several may be on one host. */
const inShort = ({ url }: Hook) => url.replace('https://', '');

/** Everything about webhooks, for somebody who may look after them. */
export function Webhooks() {
  const { me, organisation, workspace } = useHere();
  const say = useToast();
  const at = `/organisations/${organisation.id}/workspaces/${workspace.id}/webhooks`;
  const [hooks, setHooks] = useState<Hook[]>();
  const [problem, setProblem] = useState('');
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState('');
  const [test, setTest] = useState<Testing>();
  const [showing, setShowing] = useState<Hook>();
  const [explaining, setExplaining] = useState(false);
  const [busy, setBusy] = useState('');
  const { guard, dialog } = useAgain(me);
  const { consider, dialog: question } = useQuestion();
  const read = useCallback(
    () =>
      ask<{ hooks: Hook[] }>(at).then(
        (all) => {
          setHooks(all.hooks);
          setProblem('');
        },
        (e: Refused) => setProblem(e.message),
      ),
    [at],
  );
  useEffect(() => {
    read();
  }, [read]);
  const send = async (hook: Hook) => {
    const mine = { hook };
    setTest(mine);
    const after = await ask<Sent>(`${at}/test`, { id: hook.id }, me.token).then(
      (sent) => ({ hook, sent }),
      (e: Refused) => ({ hook, problem: e.message }),
    );
    // Unless somebody closed it meanwhile
    setTest((now) => (now === mine ? after : now));
    await read();
  };
  const resume = async ({ id }: Hook) => {
    setBusy(id);
    await ask(`${at}/resume`, { id }, me.token).then(
      () => say('Webhook resumed'),
      (e: Refused) => say(e.message, 'bad'),
    );
    setBusy('');
    await read();
  };
  const stop =
    ({ id }: Hook, what: 'pause' | 'remove', done: string) =>
    async () => {
      await ask(`${at}/${what}`, { id }, me.token).then(
        () => say(done),
        (e: Refused) => {
          if (e.problem.status !== 404) throw e;
          say('Somebody had removed it already');
        },
      );
      await read();
    };
  const pause = (hook: Hook) =>
    consider({
      title: `Pause ${inShort(hook)}?`,
      about:
        'Calls that wait to be tried again are dropped, and what happens while it is paused is not sent later. You can still send a test.',
      yes: 'Pause',
      work: stop(hook, 'pause', 'Webhook paused'),
    });
  const remove = (hook: Hook) =>
    consider({
      title: `Remove ${inShort(hook)}?`,
      about:
        'It stops at once. Its secret and its list of calls are deleted, and calls that wait to be tried again are not sent. The audit trail keeps that it was here.',
      yes: 'Remove',
      danger: true,
      work: stop(hook, 'remove', 'Webhook removed'),
    });

  const add = (
    <Button kind="primary" icon={Plus} onClick={() => setAdding(true)}>
      Add a webhook
    </Button>
  );
  return (
    <div className="stack">
      {problem && <Message tone="bad">{problem}</Message>}
      {!hooks && !problem && <Moment />}
      {hooks
        ?.filter((h) => h.status === 'stopped')
        .map((h) => (
          <Message
            key={h.id}
            tone="warn"
            title={`ChurnGrid has paused ${inShort(h)}.`}
            actions={
              <Button small busy={busy === h.id} onClick={() => resume(h)}>
                Resume<span className="sr"> {inShort(h)}</span>
              </Button>
            }
          >
            Every call there failed for 24 hours. What happens while it is paused is not sent later. Send a test, and
            resume it once that works.
          </Message>
        ))}
      {hooks && (
        <Card
          title="Webhooks"
          about="ChurnGrid calls your address when something happens. Each call is signed, so you can check that it is genuine."
          actions={
            hooks.length > 0 && (
              <span className="row">
                <Button onClick={() => setExplaining(true)}>How to check a call</Button>
                {add}
              </span>
            )
          }
          flush
        >
          {hooks.length === 0 ? (
            <Empty icon={Webhook} title="No webhooks yet" actions={add}>
              Add one to tell another system, such as your CRM, when something happens here.
            </Empty>
          ) : (
            <Table<Hook>
              label="Addresses"
              rows={hooks}
              rowKey={(h) => h.id}
              columns={[
                { title: 'Address', cell: (h) => <strong className="wrap">{h.url}</strong> },
                {
                  title: 'Status',
                  cell: (h) => <Badge tone={STATUS[h.status][0]}>{STATUS[h.status][1]}</Badge>,
                },
                {
                  title: 'Sends when',
                  wide: true,
                  cell: (h) => h.events.map((e) => <div key={e}>{WEBHOOK_EVENTS[e].when}</div>),
                },
                {
                  title: 'Last call',
                  cell: (h) =>
                    h.last?.triedAt ? (
                      <>
                        {ago(h.last.triedAt)}
                        <div className="muted small">
                          {short(h.last)}. {why(h.last)}
                        </div>
                      </>
                    ) : (
                      'None yet'
                    ),
                },
                {
                  title: 'Change',
                  actions: true,
                  cell: (h) => {
                    const which = <span className="sr"> {inShort(h)}</span>;
                    return (
                      <span className="row">
                        <Button small onClick={() => send(h)}>
                          Send a test<span className="sr"> to {inShort(h)}</span>
                        </Button>
                        <Button small onClick={() => setShowing(h)}>
                          Calls<span className="sr"> to {inShort(h)}</span>
                        </Button>
                        {(h.status === 'active' || h.status === 'failing') && (
                          <Button small onClick={() => pause(h)}>
                            Pause{which}
                          </Button>
                        )}
                        {h.status === 'paused' && (
                          <Button small busy={busy === h.id} onClick={() => resume(h)}>
                            Resume{which}
                          </Button>
                        )}
                        <Button small onClick={() => remove(h)}>
                          Remove{which}
                        </Button>
                      </span>
                    );
                  },
                },
              ]}
            />
          )}
        </Card>
      )}
      <Add
        open={adding}
        onClose={() => setAdding(false)}
        add={async (form) => {
          const made = await guard(() => ask<{ secret: string }>(at, form, me.token));
          if (!made) return;
          setAdding(false);
          setSecret(made.secret);
          await read();
        }}
      />
      <Dialog
        open={Boolean(secret)}
        wide
        title="Copy the signing secret"
        about="This is the only time it is shown. Your system uses it to check that a call came from ChurnGrid. Keep it like a password. If it is lost, remove this webhook and add it again to get a new one."
        footer={
          <Button kind="primary" onClick={() => setSecret('')}>
            I have copied it
          </Button>
        }
      >
        <Code language="bash" name="the secret">
          {secret}
        </Code>
        <h3>How to check a call</h3>
        <Checking />
      </Dialog>
      <Dialog
        open={explaining}
        onClose={() => setExplaining(false)}
        wide
        title="How to check a call"
        about="Each webhook has a signing secret, which was shown when it was added. Your system uses it to check that a call came from ChurnGrid."
        footer={<Button onClick={() => setExplaining(false)}>Close</Button>}
      >
        <Checking />
      </Dialog>
      <Dialog
        open={Boolean(test)}
        onClose={() => setTest(undefined)}
        wide
        title="Test call"
        about={test?.hook.url}
        footer={<Button onClick={() => setTest(undefined)}>Close</Button>}
      >
        {test?.problem && <Message tone="bad">{test.problem}</Message>}
        {test && !test.problem && (
          <div role="status">
            {!test.sent && 'Waiting for an answer. This can take up to 25 seconds.'}
            {test.sent && (
              <>
                <Badge tone={good(test.sent) ? 'ok' : 'bad'}>{short(test.sent)}</Badge>{' '}
                {test.sent.answer ? `in ${test.sent.ms.toLocaleString('en-GB')} ms` : why(test.sent)}
              </>
            )}
          </div>
        )}
        {test?.sent && (
          <>
            <p className="hint">
              This was an example of “{WEBHOOK_EVENTS[JSON.parse(test.sent.body).type as WebhookEvent].when}”, with
              made-up values and <code>"test": true</code>. A test is sent once. Any other call is tried again for 24
              hours, with longer and longer waits, until the answer is a status from 200 to 299.
            </p>
            <h3>Headers</h3>
            <Code language="bash" name="the headers">
              {Object.entries(test.sent.headers)
                .map(([name, value]) => `${name}: ${value}`)
                .join('\n')}
            </Code>
            <h3>Body</h3>
            <Code language="json" name="the body">
              {JSON.stringify(JSON.parse(test.sent.body), null, 2)}
            </Code>
          </>
        )}
      </Dialog>
      <Dialog
        open={Boolean(showing)}
        onClose={() => setShowing(undefined)}
        wide
        title="Calls in the last 7 days"
        about={showing?.url}
        footer={<Button onClick={() => setShowing(undefined)}>Close</Button>}
      >
        {showing && <Calls at={`${at}/calls/one?id=${showing.id}`} />}
      </Dialog>
      {question}
      {dialog}
    </div>
  );
}

function Calls({ at }: { at: string }) {
  const [calls, setCalls] = useState<Call[]>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    ask<{ calls: Call[] }>(at).then(
      (all) => setCalls(all.calls),
      (e: Refused) => setProblem(e.message),
    );
  }, [at]);
  if (problem) return <Message tone="bad">{problem}</Message>;
  if (!calls) return <Moment />;
  if (calls.length === 0)
    return (
      <Empty icon={Webhook} title="No calls yet">
        Send a test to see one.
      </Empty>
    );
  return (
    <Table<Call>
      label="Calls"
      dense
      rows={calls}
      rowKey={(c) => c.id}
      columns={[
        { title: 'Happened', cell: (c) => moment(c.at) },
        {
          title: 'Event',
          cell: (c) => (
            <>
              {WEBHOOK_EVENTS[c.type].when} {c.test && <span className="muted">(test)</span>}
            </>
          ),
        },
        {
          title: 'Answer',
          cell: (c) => {
            if (c.status === 'waiting' && !c.nextAt) return 'On its way';
            const tried = c.answer !== null || c.problem !== null;
            return (
              <>
                {tried && <Badge tone={good(c) ? 'ok' : c.nextAt ? 'warn' : 'bad'}>{short(c)}</Badge>}
                {why(c) && tried && <div className="muted small">{why(c)}</div>}
                {!tried && !c.nextAt && 'Not sent, because the webhook was paused'}
                {c.nextAt && <div className="muted small">Next try {moment(c.nextAt)}</div>}
                {tried && c.status === 'failed' && !c.test && <div className="muted small">Not tried again</div>}
              </>
            );
          },
        },
        { title: 'Tries', number: true, cell: (c) => c.tries },
      ]}
    />
  );
}

function Add(props: { open: boolean; onClose: () => void; add: (form: object) => Promise<void> }) {
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const close = () => {
    clear();
    props.onClose();
  };
  return (
    <Dialog
      open={props.open}
      // What it makes is shown once, so it waits until there is an answer
      onClose={busy ? undefined : close}
      title="Add a webhook"
      about="ChurnGrid sends a signed message to this address when one of these happens."
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form="new-webhook" busy={busy}>
            {busy ? 'Adding' : 'Add'}
          </Button>
        </>
      }
    >
      <form
        id="new-webhook"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const { url } = valuesOf(form.current);
          const events = new FormData(e.currentTarget).getAll('events');
          run(() => props.add({ url, events }));
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <Field
          label="Address"
          error={faults.url}
          hint="It starts with https://. Addresses in a private network are refused."
        >
          <TextField
            name="url"
            type="url"
            placeholder="https://crm.fernhill.example/churngrid"
            maxLength={2100}
            autoCapitalize="none"
            spellCheck={false}
            data-first
          />
        </Field>
        <fieldset className="stack" aria-describedby={faults.events && 'events-fault'}>
          <legend className="lab">Send when</legend>
          {faults.events && (
            <p className="err" id="events-fault">
              {faults.events}
            </p>
          )}
          {Object.entries(WEBHOOK_EVENTS).map(([value, { when }]) => (
            <Checkbox key={value} name="events" value={value}>
              {when} <code className="muted">{value}</code>
            </Checkbox>
          ))}
          <p className="hint">
            For now only “{WEBHOOK_EVENTS['source.drift'].when}” is sent. The others come with scoring and monitoring.
          </p>
        </fieldset>
      </form>
    </Dialog>
  );
}

/** What whoever writes the other side has to know. */
export function Checking() {
  const [language, setLanguage] = useState<keyof typeof GENUINE>('python');
  return (
    <>
      <Segmented
        label="Language of the check"
        options={[
          { value: 'python', label: 'Python' },
          { value: 'js', label: 'JavaScript' },
        ]}
        value={language}
        onChange={(l) => setLanguage(l as typeof language)}
      />
      <Code language={language} name="the check">
        {GENUINE[language]}
      </Code>
      <ul className="hint">
        <li>ChurnGrid sends a POST request with JSON. “Send a test” beside a webhook shows you one.</li>
        <li>Give this code the body exactly as it arrived, before anything reads it as JSON.</li>
        <li>Answer with a status from 200 to 299 within 10 seconds, and do the work afterwards.</li>
        <li>
          The same call may arrive twice, with the same <code>id</code>.
        </li>
        <li>
          Leave out calls with <code>"test": true</code>. They are signed too, and their values are made up.
        </li>
      </ul>
    </>
  );
}
